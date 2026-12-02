const localTime = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit', second: '2-digit'});
const shortTime = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
const fmt = new Intl.NumberFormat(undefined, {maximumFractionDigits: 3});

function drawChart(canvas, tooltip, samples, metric, unit, spark = false) {
  const points = samples.map(item => [Date.parse(item.timestamp), item.measurements[metric]]);
  const readings = points.filter(([, value]) => Number.isFinite(value));
  const dpi = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (width < 1 || height < 1) return;
  canvas.width = Math.round(width * dpi);
  canvas.height = Math.round(height * dpi);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpi, dpi);
  ctx.font = '11px "Segoe UI", sans-serif';
  ctx.fillStyle = '#536780';
  canvas.onpointermove = null;
  if (tooltip) tooltip.style.display = 'none';
  if (!readings.length) {
    if (!spark) ctx.fillText('No samples for this measurement and time range.', 12, height / 2);
    return;
  }
  const left = spark ? 2 : 53, right = width - (spark ? 3 : 19);
  const top = spark ? 3 : 16, bottom = height - (spark ? 3 : 29);
  const minimum = Math.min(...readings.map(([, value]) => value));
  const maximum = Math.max(...readings.map(([, value]) => value));
  const pad = Math.max((maximum - minimum) * .15, Math.abs(maximum) * .004, .001);
  const lower = minimum - pad, upper = maximum + pad;
  const start = points[0][0], end = points.at(-1)[0];
  const time = end - start > 3600000 ? shortTime : localTime;
  const x = stamp => end === start ? (left + right) / 2 : left + (stamp - start) * (right - left) / (end - start);
  const y = value => bottom - (value - lower) * (bottom - top) / (upper - lower);
  if (!spark) {
    ctx.strokeStyle = '#dbe4ef';
    ctx.beginPath();
    for (let band = 0; band <= 4; band++) {
      const value = lower + (upper - lower) * band / 4;
      ctx.moveTo(left, y(value));
      ctx.lineTo(right, y(value));
      ctx.fillText(fmt.format(value), 2, y(value) + 4);
    }
    ctx.stroke();
    ctx.textAlign = 'center';
    const ticks = end === start ? [start] : [start, start + (end - start) / 2, end];
    for (const stamp of ticks) {
      const position = Math.max(58, Math.min(width - 56, x(stamp)));
      ctx.fillText(time.format(stamp), position, height - 8);
    }
  }
  ctx.strokeStyle = '#2471d1';
  ctx.lineWidth = spark ? 1.6 : 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let gap = true;
  for (const [stamp, value] of points) {
    if (!Number.isFinite(value)) {
      gap = true;
      continue;
    }
    if (gap) ctx.moveTo(x(stamp), y(value));
    else ctx.lineTo(x(stamp), y(value));
    gap = false;
  }
  ctx.stroke();
  if (!spark || readings.length === 1) {
    const [stamp, value] = readings.at(-1);
    ctx.fillStyle = '#2471d1';
    ctx.beginPath();
    ctx.arc(x(stamp), y(value), spark ? 2 : 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  if (!tooltip) return;
  canvas.onpointermove = event => {
    const box = canvas.getBoundingClientRect();
    const relative = event.clientX - box.left;
    const closest = readings.reduce((best, point) => Math.abs(x(point[0]) - relative) < Math.abs(x(best[0]) - relative) ? point : best);
    tooltip.textContent = localTime.format(closest[0]) + ' · ' + fmt.format(closest[1]) + ' ' + unit;
    tooltip.style.display = 'block';
    tooltip.style.left = Math.max(0, Math.min(width - tooltip.offsetWidth, relative + 10)) + 'px';
    tooltip.style.top = Math.max(0, y(closest[1]) - 30) + 'px';
  };
  canvas.onpointerleave = () => { tooltip.style.display = 'none'; };
}
