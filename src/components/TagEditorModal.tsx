import { useEffect, useState } from "react";
import { Loader2, Save, Tag } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import type { TrackMeta } from "../types";
import Modal from "./Modal";

interface TagEditorModalProps {
  track: TrackMeta | null;
  onClose: () => void;
}

export default function TagEditorModal({ track, onClose }: TagEditorModalProps) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";

  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [album, setAlbum] = useState("");
  const [albumArtist, setAlbumArtist] = useState("");
  const [trackNo, setTrackNo] = useState("");
  const [year, setYear] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!track) return;
    setTitle(track.title ?? "");
    setArtist(track.artist ?? "");
    setAlbum(track.album ?? "");
    setAlbumArtist(track.albumArtist ?? "");
    setTrackNo(track.trackNo > 0 ? String(track.trackNo) : "");
    setYear(track.year > 0 ? String(track.year) : "");
  }, [track]);

  const inputCls = isLiquid
    ? "w-full h-9 rounded-xl liquid-input px-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
    : "w-full h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]";

  const submit = async () => {
    if (!track || saving) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      useStore.getState().toast(tr("歌曲标题不能为空", "Title cannot be empty"), "error");
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateTrackTags({
        id: track.id,
        title: cleanTitle,
        artist: artist.trim(),
        album: album.trim(),
        albumArtist: albumArtist.trim(),
        trackNo: Math.max(0, parseInt(trackNo, 10) || 0),
        year: Math.max(0, parseInt(year, 10) || 0),
      });
      useStore.setState((s) => ({
        tracks: s.tracks.map((t) => (t.id === updated.id ? updated : t)),
        current:
          s.current?.kind === "track" && s.current.id === updated.id
            ? {
                ...s.current,
                title: updated.title,
                artist: updated.artist,
                album: updated.album,
              }
            : s.current,
      }));
      useStore.getState().toast(tr("音频标签已写入文件并更新曲库", "Audio tags saved to file"), "success");
      onClose();
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={track != null}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={tr("编辑本地音频标签", "Edit Audio Tags")}
      width={460}
    >
      {track && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[var(--shade)] border border-[var(--line)] text-[11px] text-[var(--ink-3)]">
            <Tag size={12} className="text-[var(--accent)] shrink-0" />
            <span className="font-semibold uppercase shrink-0">{track.format || "AUDIO"}</span>
            <span className="truncate font-mono" title={track.path}>
              {track.path}
            </span>
          </div>

          <div className="space-y-2.5">
            <div>
              <label className="block text-[11.5px] text-[var(--ink-2)] mb-1">
                {tr("歌曲标题", "Title")}
              </label>
              <input
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void submit()}
                className={inputCls}
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11.5px] text-[var(--ink-2)] mb-1">
                  {tr("艺术家", "Artist")}
                </label>
                <input
                  type="text"
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void submit()}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11.5px] text-[var(--ink-2)] mb-1">
                  {tr("专辑艺术家", "Album Artist")}
                </label>
                <input
                  type="text"
                  value={albumArtist}
                  onChange={(e) => setAlbumArtist(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void submit()}
                  className={inputCls}
                />
              </div>
            </div>

            <div>
              <label className="block text-[11.5px] text-[var(--ink-2)] mb-1">
                {tr("专辑", "Album")}
              </label>
              <input
                type="text"
                value={album}
                onChange={(e) => setAlbum(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void submit()}
                className={inputCls}
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11.5px] text-[var(--ink-2)] mb-1">
                  {tr("音轨号", "Track #")}
                </label>
                <input
                  type="number"
                  min={0}
                  max={999}
                  value={trackNo}
                  onChange={(e) => setTrackNo(e.target.value)}
                  placeholder="0"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11.5px] text-[var(--ink-2)] mb-1">
                  {tr("年份", "Year")}
                </label>
                <input
                  type="number"
                  min={0}
                  max={2100}
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                  placeholder="2025"
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              className="btn-secondary"
              disabled={saving}
              onClick={onClose}
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn-primary flex items-center gap-1.5"
              disabled={saving || !title.trim()}
              onClick={() => void submit()}
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {saving ? tr("写入中…", "Saving…") : tr("写入文件", "Save Tags")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
