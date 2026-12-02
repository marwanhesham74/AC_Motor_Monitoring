
const $ = id => document.getElementById(id);
const icons = {
  gauge: '<path d="M12 12l4-4"/><path d="M20 16a8 8 0 1 0-16 0"/><path d="M4 16h16"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  activity: '<path d="M2 12h4l3-7 5 14 3-7h5"/>',
  power: '<path d="M12 2v10m6.4-7.4a9 9 0 1 1-12.8 0"/>',
  chart: '<path d="M3 3v18h18M8 16l4-5 4 2 5-6"/>',
  shield: '<path d="M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10zM12 8v4m0 4h.01"/>',
  file: '<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM13 2v7h7M8 13h8m-8 4h8"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="10" y="10" width="4" height="4"/><path d="M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="white"/><circle cx="15" cy="17" r="2" fill="white"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  bolt: '<path d="M13 2L4 13h7l-1 9 10-12h-7l1-8z"/>',
  thermometer: '<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0zM12 11v7"/>',
  rotate: '<path d="M20 7v5h-5m4.5 0a7.5 7.5 0 1 0-2 5.1"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>'
};
const icon = name => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
const pages = {
  overview: ['Overview','grid'], live: ['Live Monitoring','activity'], control: ['Motor Control','power'],
  analytics: ['Analytics','chart'], faults: ['Faults & Alerts','shield'], reports: ['Reports','file'],
  device: ['Device Settings','chip'], system: ['System Settings','settings'],
};
const sensors = {
  voltage_v: ['Voltage','V','bolt',1], current_a: ['Current','A','activity',2], active_power_w: ['Active power','W','bolt',1],
  temperature_c: ['Temperature','°C','thermometer',1], rpm: ['Speed','rpm','rotate',0],
  vibration_events: ['Vibration','events/s','activity',0],
  vibration_rms_g: ['Vibration','g RMS','activity',3], power_factor: ['Power factor','','gauge',2],
  frequency_hz: ['Frequency','Hz','activity',2], energy_kwh: ['Energy counter','kWh','bolt',5],
  apparent_power_va: ['Apparent power','VA','bolt',1]
};
const measurementEntries = () => Object.entries(sensors).filter(([key]) => snapshot.cloud
  ? !['rpm','vibration_rms_g','apparent_power_va'].includes(key) : key !== 'vibration_events');
const chartable = () => measurementEntries().slice(0, snapshot.cloud ? 5 : 6).map(([key]) => key);
const defaultSnapshot = {state:'OFFLINE', alert_count:0, latest:null};
let snapshot = defaultSnapshot, page = 'overview', signedIn = false, generation = 0, history = [], toastTimer;
let pollTimer;
let chartKey = 'current_a', range = '15', reportDays = '1', lastConfigStatus = '';
const dateFormat = new Intl.DateTimeFormat(undefined, {dateStyle:'medium',timeStyle:'short'});
const stamp = value => value ? dateFormat.format(new Date(value)) : '—';
const escape = value => String(value ?? '—').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const label = value => value ? value.toLowerCase().replaceAll('_',' ').replace(/\b\w/g, char => char.toUpperCase()) : '—';
const stateLabel = value => value === 'IDLE' ? 'Stopped' : label(value);
const tone = value => ['RUNNING','CONFIRMED','ONLINE','SENT','APPLIED','ACKNOWLEDGED'].includes(value) ? 'good' :
  ['WARNING','STARTING','STOPPING','PENDING','RETRY'].includes(value) ? 'warn' :
  ['CRITICAL','TRIPPED','REJECTED','TIMED_OUT','FAILED'].includes(value) ? 'bad' : '';
const pill = (value, name = label(value), className = tone(value)) => '<span class="pill ' + className + '">' + escape(name) + '</span>';
const number = (value, digits = 2) => Number.isFinite(value) ? value.toLocaleString(undefined,{maximumFractionDigits:digits,minimumFractionDigits:digits}) : '—';
const reading = () => 0;
const options = (entries, selected) => entries.map(([id, name]) =>
  '<option value="' + escape(id) + '"' + (id === selected ? ' selected' : '') + '>' + escape(name) + '</option>').join('');

const interfaceSnapshot = {
  cloud: true, source: 'hardware', state: 'OFFLINE', motor_name: 'Induction Motor 01',
  device_id: 'motor-001', device_online: false, alert_count: 0, control_enabled: false, latest: null
};

async function api(path, method = 'GET') {
  if (method !== 'GET') throw new Error('Interface only.');
  const route = path.split('?')[0];
  if (route === 'device') return interfaceSnapshot;
  if (route === 'settings') return {
    revision: 0, applied_revision: 0, config_status: 'UNCONFIGURED',
    payload: {recipients: [], notification_categories: []}
  };
  if (route === 'reports') return {
    metrics: {}, sample_count: 0, fault_count: 0, critical_count: 0,
    start: null, end: null, runtime_hours: null, energy_kwh: null, source: null
  };
  if (route === 'notifications/inbox') return null;
  return [];
}

function notify(message) {
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3500);
}

function action(operation) {
  return async event => {
    event?.preventDefault();
    const button = event?.currentTarget;
    if (button instanceof HTMLButtonElement) button.disabled = true;
    try { await operation(event); } catch (error) { notify(error.message); }
    finally {
      if (button instanceof HTMLButtonElement && button.isConnected) button.disabled = false;
      refreshSnapshot();
    }
  };
}

function pane(title, description, inner, tools = '') {
  return '<section class="panel"><div class="panel-header"><div><h2>' + escape(title) + '</h2>' +
    (description ? '<p>' + escape(description) + '</p>' : '') + '</div>' + tools + '</div>' + inner + '</section>';
}

function heading(title, description) {
  const source = '';
  return '<div class="page-head"><div><h1>' + escape(title) + '</h1>' +
    (description ? '<p>' + escape(description) + '</p>' : '') + '</div>' + source + '</div>';
}

function table(headers, body, empty = 'No records yet.') {
  if (!body.length) return '<p class="empty">' + escape(empty) + '</p>';
  return '<div class="table-wrap"><table><thead><tr>' +
    headers.map(value => '<th scope="col">' + escape(value) + '</th>').join('') + '</tr></thead><tbody>' +
    body.map(({cells, id, highlight}) => '<tr' + (id ? ' id="' + id + '"' : '') + (highlight ? ' class="highlight"' : '') + '>' +
    cells.map(value => '<td>' + value + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}

const row = (...cells) => ({cells});
const context = () => '<div class="context"><div>Motor state&nbsp; <span id="motor-state"></span></div><div>Device&nbsp; <strong id="device-state"></strong></div><div>Last telemetry&nbsp; <strong id="last-telemetry"></strong></div><div>Active faults&nbsp; <strong id="active-faults"></strong></div></div>';

function cards() {
  return '<div class="grid-measurements">' + chartable().map(key => {
    const [name, unit, glyph] = sensors[key];
    return '<section class="card" id="card-' + key + '"><div class="card-title"><span>' + name + '</span><span>' + icon(glyph) + '</span></div>' +
      '<div class="card-body"><div><span class="reading" id="value-' + key + '">—</span> <span class="unit">' + unit +
      '</span></div><canvas class="spark" id="spark-' + key + '" aria-hidden="true"></canvas></div><div class="freshness" id="quality-' + key + '">Waiting for telemetry</div></section>';
  }).join('') + '</div>';
}

function chart() {
  const picker = '<div class="toolbar"><label>Measurement<select id="metric">' + options(
    measurementEntries().map(([id, item]) => [id, item[0]]), chartKey) +
    '</select></label><label>Time range<select id="range">' + options([['5','Last 5 minutes'],['15','Last 15 minutes'],
    ['60','Last hour'],['1440','Last 24 hours'],['custom','Custom range']], range) + '</select></label></div>';
  return pane('Telemetry trend','Timestamps use your local timezone.', '<div id="custom-range"></div><div class="chart-layout">' +
    '<canvas id="chart" role="img" aria-label="Historical telemetry trend"></canvas><div id="chart-tooltip" class="chart-tooltip"></div></div>', picker);
}

function fields(values) {
  return '<div class="field-grid">' + values.map(([key, name, kind, detail]) => '<label>' + escape(name) +
    '<input name="' + key + '" type="' + (kind || 'text') + '"' + (kind === 'number' ? ' step="any"' : '') +
    (detail ? ' placeholder="' + escape(detail) + '"' : '') + '></label>').join('') + '</div>';
}

const motorFields = [
  ['motor_name','Motor name'],['motor_type','Motor type'],['rated_voltage','Rated voltage (V)','number','Unconfirmed'],
  ['rated_current','Rated current (A)','number','Unconfirmed'],['rated_power','Rated power (W)','number','Unconfirmed'],
  ['rated_rpm','Rated speed (rpm)','number','Unconfirmed'],
];
const sensorFields = [
  ['electrical_sensor','Electrical meter'],['temperature_sensor','Temperature sensor'],
  ['vibration_sensor','Vibration sensor'],['rpm_sensor','Speed sensor'],['telemetry_interval_s','Telemetry interval (s)','number'],
];
const thresholdFields = [
  ['current_warn','Current warning (A)'],['current_trip','Critical current (A)'],['temperature_warn','Temperature warning (°C)'],
  ['temperature_trip','Critical temperature (°C)'],['vibration_warn','Vibration warning (g RMS)'],['vibration_trip','Critical vibration (g RMS)'],
  ['voltage_min','Voltage minimum (V)'],['voltage_max','Voltage maximum (V)'],['power_max','Active power limit (W)'],
  ['rpm_min','Low speed (rpm)'],['persistence_s','Alert persistence (s)'],
].map(([id, text]) => [id,text,'number']);
const scenarioOptions = [
  ['normal','Normal operation'],['starting','Motor starting'],['overcurrent','Overcurrent warning'],
  ['overtemperature','Temperature warning'],['overheat_trip','Critical overheating and trip'],
  ['vibration','Excessive vibration'],['rpm_drop','Unexpected RPM drop'],['sensor_disconnected','Temperature sensor disconnected'],
  ['offline','Device offline']
];
function scenarioPane() {
  return pane('Simulation scenarios','Select a scenario to publish telemetry and events through MQTT.',
    '<form class="toolbar" id="scenario-form"><label>Scenario<select id="scenario">' + options(scenarioOptions) +
    '</select></label><button class="button primary" type="submit">Run scenario</button></form>');
}

function settingsPage(system) {
  if (!signedIn) return pane('Operator access','Sign in to view or edit configuration.',
    '<button class="button primary" id="settings-login">Operator sign in</button>');
  const save = '<div class="settings-actions actions"><button class="button primary">Save configuration</button><span id="sync-status" role="status"></span></div>';
  if (snapshot.cloud && !system) return pane('Device configuration', 'Wi-Fi is configured on the ESP32. Alarm thresholds are set in the sketch.', '<p>JSY1031 meter · DS18B20 temperature · digital vibration</p>');
  if (system) {
    const email = fields([['recipients','Email recipients','text','Comma-separated addresses'],['cooldown_s','Email cooldown (s)','number']]);
    const categories = ['Electrical','Thermal','Mechanical','Communication','Device'].map(name =>
      '<label class="check"><input type="checkbox" value="' + name + '" name="category">' + name + '</label>').join('');
    return '<form id="settings-form">' + pane('Email notifications','Configure alarm categories, recipients and resend cooldowns.',
      email + '<div class="toolbar hint">' + categories + '</div>') + save + '</form>' +
      pane('Delivery log','SMTP attempts and their outcomes.', '<div id="deliveries"></div>',
        '<button class="button" id="test-email">Send test email</button>') +
      pane('Development inbox','Captured local emails.', '<div id="mail-inbox"></div>') +
      pane('Audit history','Operator actions for this device.', '<div id="audit-log"></div>');
  }
  return '<form id="settings-form">' + pane('Motor configuration','The motor nameplate values are optional until confirmed.',fields(motorFields)) +
    pane('Sensors and communication','Assigned sensor labels and telemetry interval.',fields(sensorFields)) +
    pane('Protection thresholds','Demonstration values are evaluated by the server for advisory alerts.',fields(thresholdFields)) + save + '</form>';
}

function render() {
  generation++;
  const [path] = location.hash.slice(1).split('?');
  page = Object.hasOwn(pages,path) ? path : 'overview';
  document.body.classList.remove('menu-open');
  $('breadcrumb').textContent = pages[page][0];
  document.querySelectorAll('.nav-item').forEach(link => {
    if (link.getAttribute('href') === '#' + page) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  const sequence = generation;
  let output;
  if (snapshot.edge && ['reports','system'].includes(page)) {
    $('main').innerHTML = heading(pages[page][0], 'Cloudflare deployment') +
      '<p class="hint">This section will be available after its cloud integration is configured.</p>';
    return;
  }
  switch (page) {
    case 'overview':
      output = heading(snapshot.motor_name || 'Motor overview','Operating status and live measurements') + context() + cards() +
        '<div class="two-columns">' + chart() + pane('Recent faults','Latest protection events.', '<div id="compact-faults"></div>',
          '<a class="button" href="#faults">All faults ' + icon('arrow') + '</a>') + '</div>' +
        pane('Additional measurements','Latest recorded readings.', '<dl class="secondary" id="secondary"></dl>') +
        (snapshot.source === 'simulation' ? scenarioPane() : '');
      break;
    case 'live':
      output = heading('Live Monitoring','Device telemetry and signal freshness') + context() + cards() + chart() +
        (snapshot.source === 'simulation' ? scenarioPane() : '');
      break;
    case 'control':
      output = heading('Motor Control','Device feedback, command acknowledgements and control history') + context() +
        pane('Motor commands', snapshot.cloud ? 'Remote Stop sends a request to the ESP32.' : snapshot.control_enabled ? 'Commands operate the simulated device.' : 'Physical command output is disabled in this build.',
          '<dl class="secondary" id="feedback"></dl><div class="actions hint">' +
          (snapshot.cloud ? '' : '<button class="button primary" data-command="START">Start motor</button>') +
          '<button class="button danger" data-command="STOP">Stop motor</button>' +
          (snapshot.cloud ? '' : '<button class="button" data-command="RESET">Reset fault</button>') +
          '</div><p id="control-note" class="hint"></p>') +
        pane('Command history','An acknowledgement and device confirmation are recorded separately.', '<div id="commands"></div>');
      break;
    case 'analytics':
      output = heading('Analytics','Stored measurements and observed operating time') + chart() +
        pane('Last 24 hours','Runtime and energy calculated from valid consecutive samples.', '<dl id="analytics-summary" class="secondary"></dl>');
      break;
    case 'faults':
      output = heading('Faults & Alerts','Inspect and acknowledge protection and communication events') +
        pane('Fault log','Active faults and resolved events are shown together.', '<div id="faults-table"></div>');
      break;
    case 'reports':
      output = heading('Reports','Summaries and exports generated from stored telemetry') +
        pane('Motor report','Select the period and export the summary.', '<div id="report"></div>',
          '<div class="toolbar"><label>Period<select id="report-days">' + options([['1','Last 24 hours'],['7','Last 7 days']],reportDays) +
          '</select></label><a class="button" id="csv">' + icon('download') + ' CSV</a><a class="button" id="pdf">' +
          icon('download') + ' PDF</a></div>');
      break;
    default:
      output = heading(pages[page][0],page === 'device' ? 'Motor identity, sensors and advisory thresholds' : 'Email preferences and operator history') + settingsPage(page === 'system');
  }
  $('main').innerHTML = output;
  if ($('metric')) {
    $('metric').onchange = event => { chartKey = event.target.value; draw(); };
    $('range').onchange = event => { range = event.target.value; configureRange(); };
    configureRange();
  }
  $('settings-login')?.addEventListener('click', openLogin);
  $('scenario-form')?.addEventListener('submit',action(async () => {
    if (!signedIn) { openLogin(); return; }
    await api('simulation','POST',{scenario:$('scenario').value});
    notify('Scenario published to MQTT');
  }));
  document.querySelectorAll('[data-command]').forEach(button => button.onclick = action(async () => {
    if (!signedIn) { openLogin(); return; }
    const command = button.dataset.command;
    if (!window.confirm('Send ' + command.toLowerCase() + ' to ' + snapshot.device_id + '?')) return;
    const result = await api('commands','POST',{command});
    notify('Command ' + label(result.status).toLowerCase());
    loadCommands().catch(showError);
  }));
  if ($('report-days')) $('report-days').onchange = event => {
    reportDays = event.target.value;
    loadReport().catch(showError);
  };
  if ($('settings-form')) loadSettings(sequence).catch(showError);
  else refreshPage().catch(showError);
  refreshSnapshot();
}

function configureRange() {
  $('custom-range').innerHTML = range === 'custom' ?
    '<form class="toolbar hint" id="custom-form"><label>From<input id="start" type="datetime-local" required></label>' +
    '<label>To<input id="end" type="datetime-local" required></label><button class="button">Apply</button></form>' : '';
  if (range === 'custom') {
    $('custom-form').onsubmit = action(() => loadHistory(true));
  } else loadHistory().catch(showError);
}

async function loadHistory(custom = false) {
  const sequence = generation;
  if (range === 'custom' && !custom) { draw(); return; }
  let query = 'limit=900';
  const start = range === 'custom' ? new Date($('start').value) : new Date(Date.now() - Number(range)*60000);
  const end = range === 'custom' ? new Date($('end').value) : new Date();
  query += '&start=' + encodeURIComponent(start.toISOString()) + '&end=' + encodeURIComponent(end.toISOString());
  const data = await api('history?' + query);
  if (sequence !== generation) return;
  history = data;
  draw();
}

function draw() {
  const canvas = $('chart');
  if (canvas) {
    canvas.setAttribute('aria-label', sensors[chartKey][0] + ' measured over time');
    drawChart(canvas,$('chart-tooltip'),history,chartKey,sensors[chartKey][1]);
  }
  for (const key of chartable()) {
    const spark = $('spark-' + key);
    if (spark) drawChart(spark,null,history.slice(-25),key,sensors[key][1],true);
  }
}

function refreshSnapshot() {
  const online = snapshot.device_online;
  $('device-id').textContent = snapshot.device_id || 'Waiting for device';
  $('sidebar-state').textContent = online ? 'Device connected' : 'Device offline';
  $('sidebar-dot').classList.toggle('good', Boolean(online));
  $('mqtt-status').className = 'pill ' + ((snapshot.cloud ? online : snapshot.mqtt_connected) ? 'good' : 'warn');
  $('mqtt-status').textContent = 'No connection';
  $('alarm-shortcut').dataset.alerts = String(snapshot.alert_count > 0);
  $('operator').hidden = true;
  if ($('motor-state')) {
    $('motor-state').innerHTML = pill(snapshot.state,stateLabel(snapshot.state));
    $('device-state').textContent = online ? 'Online' : 'Offline';
    $('last-telemetry').textContent = stamp(snapshot.latest?.timestamp);
    $('active-faults').textContent = snapshot.alert_count;
  }
  for (const key of chartable()) {
    const value = $('value-' + key);
    if (!value) continue;
    const measured = reading(key);
    value.textContent = number(measured,sensors[key][3]);
    value.classList.toggle('small',measured == null);
    $('quality-' + key).textContent = 'Waiting for readings';
  }
  if ($('secondary')) {
    $('secondary').innerHTML = measurementEntries().slice(chartable().length).map(([id,[name,unit,,precision]]) =>
      '<div><dt>' + name + '</dt><dd>' + number(reading(id),precision) + ' ' + unit + '</dd></div>').join('');
  }
  if ($('feedback')) {
    const contactor = snapshot.latest?.contactor_feedback;
    $('feedback').innerHTML = '<div><dt>Operating state</dt><dd>' + stateLabel(snapshot.state) +
      '</dd></div><div><dt>Contactor feedback</dt><dd>' + (!online || contactor == null ? 'Unavailable' : contactor ? 'Closed' : 'Open') +
      '</dd></div><div><dt>Mode</dt><dd>' + label(snapshot.source) + '</dd></div>';
    $('control-note').textContent = !snapshot.control_enabled ? 'Command output is unavailable for physical devices.' :
      snapshot.cloud ? (online ? 'Check the measured current after the ESP32 applies relay OFF.' : 'Waiting for fresh device readings.') :
      !online ? 'Connect the simulated device to send commands.' :
      !snapshot.start_enabled ? 'Remote Start is disabled by configuration.' : 'Remote Start is enabled for this simulator.';
    document.querySelectorAll('[data-command]').forEach(button => {
      button.disabled = !online || !snapshot.control_enabled || (button.dataset.command === 'START' && !snapshot.start_enabled);
    });
  }
}

async function loadFaults() {
  const events = await api('faults');
  const recent = $('compact-faults');
  if (recent) recent.innerHTML = events.length ? events.slice(0,6).map(event =>
    '<a href="#faults?event=' + event.id + '" class="fault-compact"><span><strong>' + escape(label(event.code)) + '</strong><small>' +
    escape(stamp(event.timestamp)) + ' · ' + (event.cleared_at ? 'Resolved' : 'Active') + '</small></span>' +
    pill(event.severity) + '</a>').join('') : '<p class="empty">No recorded faults.</p>';
  if (!$('faults-table')) return;
  const highlighted = Number(new URLSearchParams(location.hash.split('?')[1] || '').get('event'));
  $('faults-table').innerHTML = table(['Event','Severity','Time','Reading','Threshold','State','Acknowledgement'],events.map(event => ({
    id:'fault-' + event.id, highlight:highlighted === event.id,
    cells:[escape(label(event.code)),pill(event.severity),escape(stamp(event.timestamp)),escape(event.value == null ? '—' : number(event.value,3)),
      escape(event.threshold == null ? '—' : number(event.threshold,3)),event.cleared_at ? 'Resolved' : 'Active',
      event.acknowledged_at ? escape(stamp(event.acknowledged_at)) : '<button class="button" data-fault="' + event.id + '">Acknowledge</button>']
  })),'No recorded faults.');
  document.querySelectorAll('[data-fault]').forEach(button => button.onclick = action(async () => {
    if (!signedIn) { openLogin(); return; }
    await api('faults/' + button.dataset.fault + '/ack','POST');
    notify('Fault acknowledged');
    await loadFaults();
  }));
}

async function loadCommands() {
  const records = await api('commands');
  if (!$('commands')) return;
  $('commands').innerHTML = table(['Command','Status','Requested','Result','Command ID'],records.map(item => row(
    escape(label(item.command)),pill(item.status),escape(stamp(item.timestamp)),escape(item.reason || 'Awaiting device'),
    '<span class="mono" title="' + escape(item.id) + '">' + escape(item.id.slice(0,8)) + '</span>')));
}

function reportSummary(report) {
  const current = report.metrics.current_a?.maximum, temp = report.metrics.temperature_c?.maximum;
  return [['Samples',report.sample_count],['Active and resolved faults',report.fault_count],['Critical faults',report.critical_count],
    ['Observed runtime',number(report.runtime_hours,4) + ' h'],['Observed energy',number(report.energy_kwh,6) + ' kWh'],
    ['Peak current',number(current,3) + ' A'],['Peak temperature',number(temp,2) + ' °C'],['Data source',label(report.source)]]
    .map(([name,value]) => '<div><dt>' + name + '</dt><dd>' + escape(value) + '</dd></div>').join('');
}

async function loadReport() {
  const days = page === 'analytics' ? '1' : reportDays;
  const target = page === 'analytics' ? 'analytics-summary' : 'report';
  const report = await api('reports?days=' + days);
  if (!$(target)) return;
  const summary = reportSummary(report);
  if (target === 'analytics-summary') { $(target).innerHTML = summary; return; }
  $('csv').hidden = true;
  $('pdf').hidden = true;
  $(target).innerHTML = '<dl class="secondary">' + summary + '</dl><p class="hint">' + escape(stamp(report.start)) +
    ' to ' + escape(stamp(report.end)) + '</p>' + table(['Measurement','Minimum','Maximum','Mean'],
      Object.entries(sensors).map(([key,[name,unit,,precision]]) => {
        const stats = report.metrics[key] || {};
        return row(escape(name + (unit ? ' (' + unit + ')' : '')),
          ...['minimum','maximum','mean'].map(kind => escape(number(stats[kind],precision))));
      }));
}

function renderSync(record) {
  if (!$('sync-status')) return;
  const summary = record.revision + ' / ' + (record.applied_revision || '—') + ' · ' + label(record.config_status);
  if (summary !== lastConfigStatus) {
    $('sync-status').textContent = 'Desired / applied revision ' + summary;
    lastConfigStatus = summary;
  }
}

async function loadSettings(sequence) {
  const record = await api('settings');
  if (sequence !== generation || !$('settings-form')) return;
  const form = $('settings-form');
  lastConfigStatus = '';
  renderSync(record);
  for (const field of form.querySelectorAll('input:not([type=checkbox])')) {
    field.value = field.name === 'recipients' ? record.payload.recipients.join(', ') : record.payload[field.name] ?? '';
  }
  for (const field of form.querySelectorAll('[name=category]')) {
    field.checked = record.payload.notification_categories.includes(field.value);
  }
  form.onsubmit = action(async () => {
    const current = await api('settings');
    const payload = {...current.payload};
    for (const field of form.querySelectorAll('input:not([type=checkbox])')) {
      payload[field.name] = field.type === 'number' ? (field.value === '' ? null : Number(field.value)) :
        field.name === 'recipients' ? field.value.split(',').map(value => value.trim()).filter(Boolean) : field.value;
    }
    const checkboxes = [...form.querySelectorAll('[name=category]')];
    if (checkboxes.length) payload.notification_categories = checkboxes.filter(field => field.checked).map(field => field.value);
    await api('settings','PUT',payload);
    notify('Configuration saved');
    renderSync(await api('settings'));
  });
  if ($('test-email')) $('test-email').onclick = action(async () => {
    await api('notifications/test','POST');
    notify('Test email queued');
    await loadSystem();
  });
  await refreshPage();
}

async function loadSystem() {
  const [deliveries, audit, emails] = await Promise.all([
    api('notifications'),api('audit'),api('notifications/inbox').catch(() => null)
  ]);
  if (!$('deliveries')) return;
  $('deliveries').innerHTML = table(['Subject','When','Status','Attempts','Details'],deliveries.map(item =>
    row(escape(item.subject),escape(stamp(item.timestamp)),pill(item.status),escape(item.attempts),escape(item.error || '—'))));
  $('audit-log').innerHTML = table(['Action','Actor','Time','Details'],audit.map(item =>
    row(escape(label(item.action)),escape(item.actor),escape(stamp(item.timestamp)),escape(JSON.stringify(item.details)))));
  $('mail-inbox').innerHTML = emails === null ? '<p class="empty">No email history.</p>' :
    table(['Subject','Recipient','Message'],emails.map(item =>
      row(escape(item.subject),escape(item.to),'<details><summary>Show message</summary><pre>' + escape(item.body) + '</pre></details>')),
      'The development inbox is empty.');
}

async function refreshPage() {
  if (page === 'overview' || page === 'faults') await loadFaults();
  else if (page === 'control') await loadCommands();
  else if (!snapshot.edge && (page === 'analytics' || page === 'reports')) await loadReport();
  else if (!snapshot.edge && signedIn && (page === 'device' || page === 'system')) {
    renderSync(await api('settings'));
    if (page === 'system') await loadSystem();
  }
}

const showError = error => notify(error.message);
function openLogin() {
  $('login-error').textContent = '';
  $('token').value = '';
  if (!$('login').open) $('login').showModal();
}
$('nav').innerHTML = Object.entries(pages).map(([id,[name,glyph]]) =>
  '<a class="nav-item" href="#' + id + '">' + icon(glyph) + '<span>' + name + '</span></a>').join('');
$('brand-icon').innerHTML = icon('gauge');
$('navigation').innerHTML = icon('menu');
$('navigation').onclick = () => document.body.classList.toggle('menu-open');
$('alarm-shortcut').innerHTML = icon('bell');
$('alarm-shortcut').onclick = () => { location.hash = 'faults'; };
$('operator').onclick = () => { if (!signedIn) openLogin(); };
$('cancel-login').onclick = () => $('login').close();
$('login-form').onsubmit = async event => {
  event.preventDefault();
  try {
    await api('session','POST',{token:$('token').value});
    signedIn = true;
    $('login').close();
    snapshot = await api('device');
    render();
    notify('Operator signed in');
  } catch (error) { $('login-error').textContent = error.message; }
};
window.addEventListener('hashchange',render);
window.addEventListener('resize',draw);

snapshot = interfaceSnapshot;
signedIn = true;
render();
