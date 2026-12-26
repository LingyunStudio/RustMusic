import type { ComponentProps } from "react";

// shadcn/ui Button 的 ghost + icon 分支。预览只使用这一组样式，无需 Slot 和变体库。
export function Button({ title, ...props }: ComponentProps<"button"> & { title: string }) {
  return (
    <button
      type="button"
      data-slot="button"
      data-variant="ghost"
      data-size="icon"
      title={title}
      aria-label={title}
      className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-inherit transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-emerald-300 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4"
      {...props}
    />
  );
}
