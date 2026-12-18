// 以身体为原点朝左飞行。内翼先抬起，外翼稍迟展开，滑翔时保持翼尖上翘。
function wing(ctx: CanvasRenderingContext2D, flap: number, glide: number, far: boolean) {
  const lift = (1 - glide) * Math.sin(flap) + glide * 0.32;
  const tip = (1 - glide) * Math.sin(flap - 0.58) + glide * 0.56;
  const elbow = -10 * lift - 2;
  const end = elbow - 11 * tip;
  const x = (far ? -9 : 12) + 6 * Math.cos(flap) * (1 - glide);
  ctx.fillStyle = far ? "#d5b877" : "#fff1ca";
  ctx.beginPath();
  ctx.moveTo(-4, 0);
  ctx.quadraticCurveTo(-4, elbow, x * 0.46, elbow);
  ctx.lineTo(x, end);
  ctx.quadraticCurveTo(x + 6, end + 6, 5, 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#203e41";
  ctx.beginPath();
  ctx.moveTo(x, end);
  ctx.lineTo(x + 4, end + 2);
  ctx.lineTo(x + 3, end + 3);
  ctx.lineTo(x + 6, end + 4);
  ctx.quadraticCurveTo(x + 4, end + 7, 5, 2);
  ctx.quadraticCurveTo(x + 2, end + 3, x, end);
  ctx.fill();
}

function crane(ctx: CanvasRenderingContext2D, phase: number, glide: number) {
  wing(ctx, phase + 0.12, glide, true);
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = "#b68f51";
  ctx.beginPath();
  ctx.moveTo(5, 0);
  ctx.lineTo(23, 3);
  ctx.moveTo(5, 1);
  ctx.lineTo(21, 5);
  ctx.moveTo(-16, -4);
  ctx.lineTo(-24, -3);
  ctx.stroke();
  ctx.strokeStyle = "#fff2d4";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-17, -4);
  ctx.bezierCurveTo(-11, -6, -12, 1, -3, 0);
  ctx.stroke();
  ctx.fillStyle = "#fff2d4";
  ctx.beginPath();
  ctx.ellipse(0, 0, 9, 3.1, 0.14, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#d5482b";
  ctx.beginPath();
  ctx.arc(-16, -5, 1.65, 0, Math.PI * 2);
  ctx.fill();
  wing(ctx, phase, glide, false);
}

/** 雁列穿过山谷，沿下方留白滑翔；在歌词和曲目信息下方淡出。 */
export function drawCranes(ctx: CanvasRenderingContext2D, w: number, h: number, time: number) {
  const progress = (time / 24 + 0.44) % 1;
  const size = Math.max(0.62, Math.min(1.24, h / 800));
  const x = w * (1.08 - progress * 1.36);
  const y = h * (0.786 - 0.042 * Math.sin(progress * 7.5 - 2));
  for (let i = 0; i < 3; i++) {
    const cx = x + i * 58 * size;
    if (cx < -32 || cx > w + 32) continue;
    const phase = time * 8.4 + i * 1.88;
    const glide = Math.min(1, Math.max(0, 0.5 + 1.1 * Math.sin(time * 1.24 - i * 0.7)));
    const cy = y + (Math.sin(time * 1.7 + i) * 6 + (i === 1 ? -24 : i * 10)
      + 1.4 * Math.sin(phase - 0.9) * (1 - glide)) * size;
    const scale = size * (1 - i * 0.12);
    ctx.save();
    const offset = (cx / w - 0.47) * 7;
    ctx.globalAlpha = (0.84 - i * 0.11) * (0.12 + 0.88 * Math.exp(-offset * offset));
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.rotate(-0.12 * Math.cos(progress * 7.5 - 2));
    crane(ctx, phase, glide);
    ctx.restore();
  }
}
