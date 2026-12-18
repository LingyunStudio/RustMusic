import type { SpectrumFrame } from "../../fx";

export interface StageFrame {
  playing: boolean;
  time: number;
  dt: number;
  energy: number;
  pulse: number;
  bands: readonly number[];
}

type Paint = (frame: StageFrame) => void;

/** 共用播放时钟。暂停时山水慢行，隐藏时停止计时。 */
export function createStageClock() {
  const quiet: number[] = [];
  const frame: StageFrame = { playing: false, time: 0, dt: 0, energy: 0, pulse: 0, bands: quiet };
  const painters = new Set<Paint>();
  let last = 0;
  let beatPending = false;
  let previousBeat = -1;
  return {
    subscribe(paint: Paint) {
      painters.add(paint);
      paint({ ...frame, dt: 0 });
      return () => { painters.delete(paint); };
    },
    beat() { beatPending = true; },
    resetTime() {
      last = 0;
      beatPending = false;
    },
    tick(now: number, audio: SpectrumFrame | null, playing = true) {
      frame.playing = playing;
      frame.dt = last ? Math.min(0.066, (now - last) / 1000 * (playing ? 1 : 0.55)) : 0;
      last = now;
      frame.time += frame.dt;
      if (!playing) {
        frame.bands = quiet;
        frame.energy = frame.pulse = 0;
        previousBeat = -1;
        beatPending = false;
        for (const paint of painters) paint(frame);
        return;
      }
      frame.bands = audio?.bands ?? quiet;
      const energy = audio?.level ?? (0.32 + 0.16 * Math.sin(frame.time * 2.5));
      frame.energy += (energy - frame.energy) * (1 - Math.exp(-frame.dt * 9));
      // 捕捉显示帧之间的短节拍，连击时限制光纹重启频率。
      const since = frame.time - previousBeat;
      if ((audio && beatPending && since > 0.38) || (!audio && since > 2.4)) {
        previousBeat = frame.time;
      }
      beatPending = false;
      frame.pulse = Math.max(0, 1 - (frame.time - previousBeat) / 0.86);
      for (const paint of painters) paint(frame);
    },
  };
}

export type StageClock = ReturnType<typeof createStageClock>;
