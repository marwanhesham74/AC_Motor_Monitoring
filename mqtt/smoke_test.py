"""Round-trip check for the motor MQTT broker. Does not operate a motor."""

import argparse
from contextlib import ExitStack, contextmanager
from getpass import getpass
import json
import os
from pathlib import Path
from queue import Empty, Queue
import secrets
import shutil
import socket
import ssl
import subprocess
import tempfile
import time

import paho.mqtt.client as mqtt


def tool(name):
    found = shutil.which(name)
    if found:
        return found
    windows = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "mosquitto" / (name + ".exe")
    if os.name == "nt" and windows.is_file():
        return str(windows)
    raise RuntimeError(f"Install Mosquitto or add {name} to PATH")


@contextmanager
def local_broker(topics):
    executable = tool("mosquitto")
    password_tool = tool("mosquitto_passwd")
    operator = ("operator-test", secrets.token_urlsafe(24))
    device = ("device-test", secrets.token_urlsafe(24))
    with ExitStack() as cleanup:
        directory = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix="motor-mqtt-")))
        passwords = directory / "passwords"
        for create, user in ((["-c"], operator), ([], device)):
            subprocess.run([password_tool, "-b", *create, str(passwords), *user], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        (directory / "acl").write_text(
            f"user {operator[0]}\ntopic read {topics['telemetry']}\ntopic read {topics['ack']}\n"
            f"topic write {topics['command']}\n\nuser {device[0]}\ntopic write {topics['telemetry']}\n"
            f"topic write {topics['ack']}\ntopic read {topics['command']}\n",
            encoding="ascii",
        )
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            port = reserve.getsockname()[1]
        config = directory / "mosquitto.conf"
        config.write_text(f"listener {port} 127.0.0.1\nallow_anonymous false\n"
                          "password_file passwords\nacl_file acl\npersistence false\n", encoding="ascii")
        log = cleanup.enter_context((directory / "broker.log").open("w+b"))
        broker = subprocess.Popen([executable, "-c", str(config)], cwd=directory,
                                  stdout=log, stderr=log)
        def stop():
            if broker.poll() is None:
                broker.terminate()
                try:
                    broker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    broker.kill()
                    broker.wait(timeout=5)
        cleanup.callback(stop)
        for _ in range(40):
            if broker.poll() is not None:
                break
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Local broker startup timed out")
        if broker.poll() is not None:
            log.seek(0)
            raise RuntimeError(log.read().decode(errors="replace").strip())
        yield "127.0.0.1", port, None, operator, device


def take(messages, description):
    try:
        return messages.get(timeout=8)
    except Empty as exc:
        raise RuntimeError(f"Timed out waiting for {description}") from exc


@contextmanager
def peer(host, port, tls, credentials, subscriptions, prefix):
    connected, subscribed, received = Queue(), Queue(), Queue()
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5,
                         client_id=f"motor-test-{credentials[0]}-{secrets.token_hex(4)}")
    client.username_pw_set(*credentials)
    if tls:
        client.tls_set_context(tls)
    client.on_connect = lambda _c, _u, _f, reason, _p: connected.put(reason)
    client.on_subscribe = lambda _c, _u, _m, reasons, _p: subscribed.put(reasons)
    client.on_message = lambda _c, _u, message: received.put(message)
    client.connect(host, port, keepalive=20)
    client.loop_start()
    try:
        reason = take(connected, "broker connection")
        if reason.is_failure:
            raise RuntimeError(f"Broker refused {credentials[0]}: {reason}")
        result, _ = client.subscribe([(prefix + topic, 1) for topic in subscriptions])
        if result != mqtt.MQTT_ERR_SUCCESS:
            raise RuntimeError(f"Could not subscribe as {credentials[0]}: {result}")
        granted = take(subscribed, "subscription confirmation")
        if any(reason.is_failure for reason in granted):
            raise RuntimeError(f"Broker rejected subscriptions for {credentials[0]}: {granted}")
        yield client, received
    finally:
        client.disconnect()
        client.loop_stop()


def transfer(sender, receiver, topic, payload):
    sent = sender.publish(topic, json.dumps(payload), qos=1, retain=False)
    sent.wait_for_publish(timeout=8)
    if not sent.is_published():
        raise RuntimeError(f"Broker did not acknowledge publication to {topic}")
    until = time.monotonic() + 8
    while time.monotonic() < until:
        try:
            message = receiver.get(timeout=max(0, until - time.monotonic()))
        except Empty:
            break
        if message.topic == topic and not message.retain:
            try:
                arrived = json.loads(message.payload)
            except ValueError:
                continue
            if arrived == payload:
                print(f"PASS {topic}")
                return
    raise RuntimeError(f"No matching message on {topic}. Check broker topic permissions.")


def check(host, port, tls, operator, device, prefix):
    with peer(host, port, tls, operator, ["telemetry", "ack"], prefix) as (dashboard, to_dashboard):
        with peer(host, port, tls, device, ["command"], prefix) as (esp, to_esp):
            nonce = secrets.token_hex(12)
            transfer(esp, to_dashboard, prefix + "telemetry",
                     {"test": True, "id": nonce, "current_a": 0.0})
            transfer(dashboard, to_esp, prefix + "command",
                     {"action": "ping", "test": True, "id": nonce})
            transfer(esp, to_dashboard, prefix + "ack",
                     {"action": "pong", "test": True, "id": nonce})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--local", action="store_true", help="Run against a temporary loopback Mosquitto broker")
    mode.add_argument("--host", help="Cloud broker hostname, without mqtts://")
    parser.add_argument("--port", type=int, default=8883)
    parser.add_argument("--ca", help="Optional broker CA certificate (.pem or .crt)")
    args = parser.parse_args()
    prefix = "ac-motor/motor-001/"
    try:
        if args.local:
            topics = {key: prefix + key for key in ("telemetry", "command", "ack")}
            with local_broker(topics) as config:
                check(*config, prefix)
        else:
            operator = (input("Operator username: ").strip(), getpass("Operator password: "))
            device = (input("ESP32 username: ").strip(), getpass("ESP32 password: "))
            check(args.host, args.port, ssl.create_default_context(cafile=args.ca), operator, device, prefix)
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"MQTT check failed: {error}\n")
    print("MQTT telemetry, command and acknowledgment all passed.")


if __name__ == "__main__":
    main()
