import assert from "node:assert/strict";
import test from "node:test";
import { createStageClock } from "../src/components/sheep/stageMotion.ts";

test("星仪和山水使用同一时钟，隐藏后恢复不快进", () => {
  const clock = createStageClock();
  const times = [];
  const off = clock.subscribe(f => times.push(f.time));
  clock.tick(100, null);
  clock.tick(140, null);
  clock.resetTime();
  clock.tick(80140, null);
  assert.deepEqual(times, [0, 0, 0.04, 0.04]);
  off();
  clock.tick(80180, null);
  assert.equal(times.length, 4);
});

test("暂停时山水慢行，清除节拍，重新播放不快进", () => {
  const clock = createStageClock();
  let frame;
  clock.subscribe(f => { frame = { ...f }; });
  clock.beat();
  clock.tick(100, { level: 1, bands: [1], beat: true });
  assert.equal(frame.pulse, 1);
  clock.resetTime();
  clock.tick(200, null, false);
  clock.tick(283, null, false);
  assert.equal(frame.playing, false);
  assert.equal(frame.pulse, 0);
  assert.equal(frame.energy, 0);
  assert.ok(frame.time > 0.04 && frame.time < 0.05);
  const time = frame.time;
  clock.resetTime();
  clock.tick(5000, null);
  assert.equal(frame.time, time);
});

test("两次绘制之间的节拍可触发光纹，短时间连击不会闪烁", () => {
  const clock = createStageClock();
  let frame;
  clock.subscribe(f => { frame = { ...f }; });
  const audio = { level: 0.7, bands: [0.5, 0.8], beat: false };
  clock.tick(100, audio);
  clock.beat();
  clock.tick(140, audio);
  assert.equal(frame.pulse, 1);
  assert.ok(frame.energy > 0);
  assert.deepEqual(frame.bands, audio.bands);
  clock.beat();
  clock.tick(180, audio);
  assert.ok(frame.pulse < 1);
  for (let t = 220; t < 1200; t += 40) clock.tick(t, audio);
  assert.equal(frame.pulse, 0);
  clock.tick(1200, null);
  assert.equal(frame.bands.length, 0);
});
