import { useEffect, useState } from "react";
import { api } from "../../api";
import Modal from "../../components/Modal";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

/** B 站扫码登录弹窗：打开期间自动轮询，过期自动换新码，关闭或卸载即终止 */
export function BiliQrModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const biliSetLogin = useStore((s) => s.biliSetLogin);
  const [qrImg, setQrImg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setQrImg(null);
      return;
    }
    let cancelled = false;

    const run = async () => {
      try {
        for (;;) {
          if (cancelled) return;
          const { key, qr } = await api.biliQrCreate();
          if (cancelled) return;
          setQrImg(qr);
          let scanned = false;
          const t0 = Date.now();
          for (;;) {
            await new Promise((r) => setTimeout(r, 1000));
            if (cancelled) return;
            if (Date.now() - t0 > 100_000 && !scanned) break;
            let status = "";
            let nickname: string | undefined;
            try {
              const r = await api.biliQrCheck(key);
              status = r.status;
              nickname = r.nickname;
            } catch {
              continue;
            }
            if (cancelled) return;
            if (status === "success") {
              biliSetLogin(true, nickname ?? "");
              useStore
                .getState()
                .toast(
                  nickname
                    ? tr(`B 站登录成功：${nickname}`, `Signed in to Bilibili: ${nickname}`)
                    : tr("B 站登录成功", "Signed in to Bilibili"),
                  "success",
                );
              onClose();
              return;
            }
            if (status === "scanned") scanned = true;
            if (status === "expired") {
              if (scanned) {
                useStore
                  .getState()
                  .toast(
                    tr("确认超时，已刷新二维码", "Confirmation timed out; QR code refreshed"),
                    "info",
                  );
              }
              break;
            }
          }
        }
      } catch (e) {
        if (!cancelled) {
          onClose();
          useStore.getState().toast(String(e), "error");
        }
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [open, biliSetLogin, onClose, tr]);

  return (
    <Modal open={open && !!qrImg} onClose={onClose} title={tr("B 站登录", "Bilibili Sign In")} width={300}>
      <div className="flex flex-col items-center gap-3 py-2">
        {qrImg && (
          <img
            src={qrImg}
            alt={tr("B站登录二维码", "Bilibili QR Code")}
            className="w-[220px] h-[220px] rounded-xl bg-white p-2"
          />
        )}
        <div className="text-[12.5px] text-[var(--ink-2)] text-center leading-relaxed">
          {tr("用 ", "Scan with the ")}
          <span className="text-[#fb7299] font-medium">
            {tr("哔哩哔哩 App", "Bilibili app")}
          </span>
          {tr(" 扫码登录", "")}
          <br />
          {tr(
            "登录后可显示视频字幕（作歌词）、按收藏排序",
            "Enables video subtitles as lyrics and sorting by favorites",
          )}
        </div>
      </div>
    </Modal>
  );
}
