#include <Arduino.h>
#include <driver/gpio.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <cctype>
#include <cstring>

// ESP32 Dev Module (classic ESP32 with GPIO16/17 available).
constexpr int MOTOR_RELAY_PIN = 26;   // IN1, motor and optional run LED
constexpr int BUZZER_RELAY_PIN = 25;  // IN2, buzzer and optional alarm LED
constexpr int TEMPERATURE_PIN = 27;
constexpr int VIBRATION_PIN = 33;
constexpr int METER_RX_PIN = 16;      // ESP32 RX <- JSY TX
constexpr int METER_TX_PIN = 17;      // ESP32 TX -> JSY RX
constexpr int MOTOR_RELAY_ON = LOW;   // Set to HIGH for an active-high board
constexpr int BUZZER_RELAY_ON = LOW;

constexpr uint32_t METER_BAUD = 9600;
constexpr uint8_t METER_ADDRESS = 1;
constexpr bool VIBRATION_ANALOG = false;  // false = DO, true = AO
constexpr int VIBRATION_ACTIVE_LEVEL = HIGH;  // Change to LOW if DO pulses low

// Software alarm thresholds from the recorded operating baseline.
// Recheck the temperature limit after measuring at normal operating temperature.
constexpr float MIN_VOLTAGE_V = 215.0f;
constexpr float MAX_VOLTAGE_V = 250.0f;
constexpr float MIN_VOLTAGE_RESET_V = 218.0f;
constexpr float MAX_VOLTAGE_RESET_V = 247.0f;
constexpr float MAX_CURRENT_A = 4.80f;
constexpr float CURRENT_RESET_A = 4.65f;
constexpr float MAX_POWER_W = 330.0f;
constexpr float POWER_RESET_W = 310.0f;
constexpr float MAX_TEMPERATURE_C = 50.0f;
constexpr float TEMPERATURE_RESET_C = 47.0f;
constexpr unsigned MAX_VIBRATION_EVENTS = 35;  // Events per one-second window
constexpr unsigned VIBRATION_RESET_EVENTS = 28;
constexpr unsigned MAX_VIBRATION_ADC = 2500;   // Analog mode, 0 to 4095
constexpr unsigned VIBRATION_RESET_ADC = 2300;
constexpr uint32_t ALARM_DELAY_MS = 2000;      // Limit must be exceeded continuously
constexpr uint32_t STARTUP_GRACE_MS = 2500;      // Electrical alarms only
constexpr uint32_t REPORT_INTERVAL_MS = 1000;  // Also the vibration window
constexpr uint32_t VIBRATION_REARM_MS = 10;
constexpr uint32_t TEMP_CONVERSION_MS = 750;
constexpr uint32_t METER_POLL_MS = 500;
constexpr uint32_t METER_TIMEOUT_MS = 250;

constexpr uint8_t REGISTER_COUNT = 9;  // 0x0048 through 0x0050
constexpr size_t RESPONSE_SIZE = 5 + 2 * REGISTER_COUNT;

OneWire oneWire(TEMPERATURE_PIN);
DallasTemperature temperatureSensor(&oneWire);
HardwareSerial meterPort(2);

enum MeterStatus { NO_REPLY, METER_OK, BAD_FRAME };

struct MeterReadings {
  float voltage;
  float current;
  float watts;
  float energy;
  float powerFactor;
  float frequency;
};

struct ThresholdAlarm {
  bool active = false;
  bool pending = false;
  uint32_t exceededAt = 0;

  bool update(bool enabled, bool exceeded, bool backInRange, uint32_t now) {
    if (!enabled || (active && backInRange)) {
      active = false;
      pending = false;
    } else if (!active) {
      if (!exceeded) {
        pending = false;
      } else if (!pending) {
        pending = true;
        exceededAt = now;
      } else if (now - exceededAt >= ALARM_DELAY_MS) {
        active = true;
        pending = false;
      }
    }
    return active;
  }
};

ThresholdAlarm voltageLimit;
ThresholdAlarm currentLimit;
ThresholdAlarm powerLimit;
ThresholdAlarm temperatureLimit;
ThresholdAlarm vibrationLimit;

MeterReadings meter{};
MeterStatus meterStatus = NO_REPLY;
uint8_t response[RESPONSE_SIZE];
size_t responseBytes = 0;
uint32_t meterRequestAt = 0;
bool awaitingMeter = false;

bool motorOn = false;
uint32_t motorStartedAt = 0;

float temperatureC = DEVICE_DISCONNECTED_C;
bool temperatureSampled = false;
uint32_t temperatureRequestedAt = 0;

unsigned vibrationEvents = 0;
unsigned vibrationPeak = 0;
unsigned vibrationValue = 0;
bool vibrationWasActive = false;
uint32_t lastVibrationEventAt = 0;
uint32_t lastAnalogSampleAt = 0;
uint32_t lastReportAt = 0;

void setRelay(int pin, int onLevel, bool enabled) {
  digitalWrite(pin, enabled ? onLevel : !onLevel);
}

void initRelay(int pin, int onLevel) {
  // Set the output latch to OFF before enabling the pin as an output.
  gpio_set_level(static_cast<gpio_num_t>(pin), !onLevel);
  pinMode(pin, OUTPUT);
  setRelay(pin, onLevel, false);
}

// Serial Monitor at 115200 baud. Send ON or OFF with Newline or CR+LF.
void updateMotorCommand(uint32_t now) {
  static char command[4];
  static size_t length = 0;

  while (Serial.available()) {
    const int input = Serial.read();
    if (input == '\r' || input == '\n') {
      if (length < sizeof(command)) {
        command[length] = '\0';
        const bool turnOn = length == 2 && std::strcmp(command, "on") == 0;
        const bool turnOff = length == 3 && std::strcmp(command, "off") == 0;
        if ((turnOn && !motorOn) || (turnOff && motorOn)) {
          motorOn = turnOn;
          if (motorOn) {
            motorStartedAt = now;
          }
          setRelay(MOTOR_RELAY_PIN, MOTOR_RELAY_ON, motorOn);
        }
      }
      length = 0;
    } else if (length < sizeof(command)) {
      command[length++] = static_cast<char>(std::tolower(input));
    }
  }
}

uint16_t modbusCrc(const uint8_t* bytes, size_t length) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < length; ++i) {
    crc ^= bytes[i];
    for (int bit = 0; bit < 8; ++bit) {
      const bool lowBitSet = crc & 1;
      crc >>= 1;
      if (lowBitSet) {
        crc ^= 0xA001;
      }
    }
  }
  return crc;
}

uint16_t registerValue(uint8_t index) {
  const uint8_t* data = response + 3 + 2 * index;
  return (static_cast<uint16_t>(data[0]) << 8) | data[1];
}

uint32_t registerPair(uint8_t index) {
  return (static_cast<uint32_t>(registerValue(index)) << 16)
         | registerValue(index + 1);
}

void requestMeter(uint32_t now) {
  while (meterPort.available()) {
    meterPort.read();
  }
  uint8_t request[] = {METER_ADDRESS, 0x03, 0x00, 0x48, 0x00, REGISTER_COUNT, 0, 0};
  const uint16_t crc = modbusCrc(request, sizeof(request) - 2);
  request[6] = crc & 0xFF;
  request[7] = crc >> 8;
  responseBytes = 0;
  meterRequestAt = now;
  awaitingMeter = true;
  meterPort.write(request, sizeof(request));
}

void updateMeter(uint32_t now) {
  if (!awaitingMeter) {
    if (now - meterRequestAt >= METER_POLL_MS) {
      requestMeter(now);
    }
    return;
  }

  while (meterPort.available() && responseBytes < RESPONSE_SIZE) {
    response[responseBytes++] = meterPort.read();
  }

  if (responseBytes == RESPONSE_SIZE) {
    awaitingMeter = false;
    const uint16_t receivedCrc =
        response[RESPONSE_SIZE - 2] | (response[RESPONSE_SIZE - 1] << 8);
    if (response[0] != METER_ADDRESS || response[1] != 0x03 ||
        response[2] != 2 * REGISTER_COUNT ||
        modbusCrc(response, RESPONSE_SIZE - 2) != receivedCrc) {
      meterStatus = BAD_FRAME;
      return;
    }

    meter.voltage = registerValue(0) / 100.0f;
    meter.current = registerPair(1) / 10000.0f;
    meter.watts = registerPair(3) / 10000.0f;
    meter.energy = registerPair(5) / 100.0f;
    meter.powerFactor = registerValue(7) / 1000.0f;
    meter.frequency = registerValue(8) / 100.0f;
    meterStatus = METER_OK;
  } else if (now - meterRequestAt >= METER_TIMEOUT_MS) {
    awaitingMeter = false;
    meterStatus = responseBytes == 0 ? NO_REPLY : BAD_FRAME;
  }
}

void updateTemperature(uint32_t now) {
  if (now - temperatureRequestedAt >= TEMP_CONVERSION_MS) {
    temperatureC = temperatureSensor.getTempCByIndex(0);
    temperatureSampled = true;
    temperatureSensor.requestTemperatures();
    temperatureRequestedAt = millis();
  }
}

void updateVibration(uint32_t now) {
  if (VIBRATION_ANALOG) {
    if (now - lastAnalogSampleAt >= 2) {
      lastAnalogSampleAt = now;
      const unsigned sample = analogRead(VIBRATION_PIN);
      if (sample > vibrationPeak) {
        vibrationPeak = sample;
      }
    }
    return;
  }

  const bool active = digitalRead(VIBRATION_PIN) == VIBRATION_ACTIVE_LEVEL;
  if (active && !vibrationWasActive && now - lastVibrationEventAt >= VIBRATION_REARM_MS) {
    ++vibrationEvents;
    lastVibrationEventAt = now;
  }
  vibrationWasActive = active;
}

void setup() {
  initRelay(MOTOR_RELAY_PIN, MOTOR_RELAY_ON);
  initRelay(BUZZER_RELAY_PIN, BUZZER_RELAY_ON);
  pinMode(VIBRATION_PIN, INPUT);
  analogReadResolution(12);
  vibrationWasActive = digitalRead(VIBRATION_PIN) == VIBRATION_ACTIVE_LEVEL;

  Serial.begin(115200);
  meterPort.begin(METER_BAUD, SERIAL_8N1, METER_RX_PIN, METER_TX_PIN);
  temperatureSensor.begin();
  temperatureSensor.setWaitForConversion(false);
  temperatureSensor.requestTemperatures();
  temperatureRequestedAt = millis();
  lastReportAt = millis();
  requestMeter(millis());
}

void loop() {
  const uint32_t now = millis();
  updateMotorCommand(now);
  updateVibration(now);
  updateMeter(now);
  updateTemperature(now);

  const bool reportDue = now - lastReportAt >= REPORT_INTERVAL_MS;
  if (reportDue) {
    lastReportAt = now;
    vibrationValue = VIBRATION_ANALOG ? vibrationPeak : vibrationEvents;
    vibrationEvents = 0;
    vibrationPeak = 0;
  }

  const bool meterValid = meterStatus == METER_OK;
  const bool tempValid = temperatureC != DEVICE_DISCONNECTED_C &&
                         temperatureC >= -55.0f && temperatureC <= 125.0f;
  const bool checkElectrical = motorOn && now - motorStartedAt >= STARTUP_GRACE_MS;
  const bool electricalValid = checkElectrical && meterValid;
  const bool voltageAlarm = voltageLimit.update(
      electricalValid, meter.voltage < MIN_VOLTAGE_V || meter.voltage > MAX_VOLTAGE_V,
      meter.voltage >= MIN_VOLTAGE_RESET_V && meter.voltage <= MAX_VOLTAGE_RESET_V, now);
  const bool currentAlarm = currentLimit.update(
      electricalValid, meter.current > MAX_CURRENT_A, meter.current <= CURRENT_RESET_A, now);
  const bool powerAlarm = powerLimit.update(
      electricalValid, meter.watts > MAX_POWER_W, meter.watts <= POWER_RESET_W, now);
  const bool tempAlarm = temperatureLimit.update(
      tempValid, temperatureC > MAX_TEMPERATURE_C, temperatureC <= TEMPERATURE_RESET_C, now);

  const unsigned vibrationTrip = VIBRATION_ANALOG ? MAX_VIBRATION_ADC : MAX_VIBRATION_EVENTS;
  const unsigned vibrationReset = VIBRATION_ANALOG ? VIBRATION_RESET_ADC : VIBRATION_RESET_EVENTS;
  const bool vibrationAlarm = vibrationLimit.update(
      true, vibrationValue > vibrationTrip, vibrationValue <= vibrationReset, now);
  const bool meterFault = checkElectrical && !meterValid;
  const bool tempFault = temperatureSampled && !tempValid;
  const bool buzzerOn = voltageAlarm || currentAlarm || powerAlarm ||
                        tempAlarm || vibrationAlarm || meterFault || tempFault;

  setRelay(BUZZER_RELAY_PIN, BUZZER_RELAY_ON, buzzerOn);
  if (!reportDue) {
    return;
  }

  // All fields are numeric for both the Serial Monitor and Serial Plotter.
  // MeterStatus: 0 = no response, 1 = valid, 2 = bad/partial frame.
  // Missing meter readings and temperature plot at zero. Check the status fields.
  Serial.printf(
      "Voltage_V:%.2f\tCurrent_A:%.4f\tPower_W:%.2f\tEnergy_kWh:%.2f"
      "\tPowerFactor:%.3f\tFrequency_Hz:%.2f\tTemperature_C:%.2f\t%s:%u"
      "\tMotor:%d\tBuzzer:%d\tMeterStatus:%d\tTempOK:%d"
      "\tVoltageAlarm:%d\tCurrentAlarm:%d\tPowerAlarm:%d\tTempAlarm:%d"
      "\tVibrationAlarm:%d\tMeterFault:%d\tTempFault:%d\n",
      meterValid ? meter.voltage : 0.0f, meterValid ? meter.current : 0.0f,
      meterValid ? meter.watts : 0.0f, meterValid ? meter.energy : 0.0f,
      meterValid ? meter.powerFactor : 0.0f, meterValid ? meter.frequency : 0.0f,
      tempValid ? temperatureC : 0.0f,
      VIBRATION_ANALOG ? "Vibration_ADC" : "Vibration_events", vibrationValue,
      motorOn, buzzerOn, meterStatus, tempValid, voltageAlarm, currentAlarm,
      powerAlarm, tempAlarm, vibrationAlarm, meterFault, tempFault);
}
