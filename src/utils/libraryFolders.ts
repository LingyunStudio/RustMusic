import type { Folder, TrackMeta } from "../types";

export interface LibraryFolderNode {
  /** 规范化唯一键（统一 `/`、去尾斜杠；Windows 盘符路径小写，用于严格边界匹配） */
  key: string;
  /** 原始目录完整路径（用于展示与打开系统文件管理器） */
  fullPath: string;
  /** 本级目录展示名 */
  name: string;
  /** 相对所属根监控目录的路径（根目录自身为空串，如 "欧美 / 摇滚"） */
  relPath: string;
  /** 本目录及所有子目录的歌曲总数（递归聚合） */
  totalCount: number;
  /** 直接位于本目录下的歌曲数（不含子目录） */
  directCount: number;
  /** 子目录列表（按名称自然排序） */
  children: LibraryFolderNode[];
  /** 是否为根监控目录 */
  isRoot: boolean;
}

/** 规范化目录路径用于比较与匹配：统一 `/`、去尾斜杠；Windows 盘符/UNC 路径不区分大小写 */
export function normalizeDirPath(raw: string): string {
  let s = raw.trim().replace(/\\/g, "/");
  // 去掉末尾多余斜杠，保留根路径 "/" 或 "C:/"
  while (s.length > 1 && s.endsWith("/") && !/^[A-Za-z]:\/$/.test(s)) {
    s = s.slice(0, -1);
  }
  if (/^[A-Za-z]:\//.test(s) || /^[A-Za-z]:$/.test(s) || s.startsWith("//")) {
    s = s.toLowerCase();
  }
  return s;
}

/** 提取音频文件所在的父目录（保留原始大小写和分隔符风格） */
export function parentDirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  if (idx <= 0) return "";
  // Windows 盘符根目录如 "C:\a.mp3" → "C:\"
  if (idx === 2 && /^[A-Za-z]:/.test(filePath)) return filePath.slice(0, 3);
  return filePath.slice(0, idx);
}

/** 提取目录末段显示名 */
export function dirBaseName(dirPath: string): string {
  const clean = dirPath.replace(/[\\/]+$/, "");
  if (!clean) return dirPath;
  const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  return idx >= 0 ? clean.slice(idx + 1) || clean : clean;
}

/** 拼接路径段，沿用父目录的分隔符习惯 */
function joinDisplayPath(base: string, seg: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const trimmed = base.endsWith("\\") || base.endsWith("/") ? base.slice(0, -1) : base;
  return `${trimmed}${sep}${seg}`;
}

/** 严格路径边界匹配：判断音频文件是否位于指定目录或其任意子目录下 */
export function isTrackInFolder(trackPath: string, folderKey: string): boolean {
  const parent = normalizeDirPath(parentDirOf(trackPath));
  if (!parent || !folderKey) return false;
  if (parent === folderKey) return true;
  const prefix = folderKey.endsWith("/") ? folderKey : `${folderKey}/`;
  return parent.startsWith(prefix);
}

/** 统计指定目录（含子目录）内存在的本地歌曲数 */
export function countTracksInFolder(tracks: TrackMeta[], folderPath: string): number {
  const key = normalizeDirPath(folderPath);
  if (!key) return 0;
  let n = 0;
  for (const t of tracks) {
    if (!t.missing && isTrackInFolder(t.path, key)) n++;
  }
  return n;
}

/**
 * 基于本地曲目路径与监控根目录，构建资料库目录分类树。
 * - 自动识别用户音乐文件夹下的多级子目录（如 华语 / 欧美 / 歌单下载子目录）；
 * - 任选父目录可查看其下全部歌曲（含子目录），任选子目录可精准筛选该分类；
 * - 若有独立拖入且不在监控根目录内的单曲，也按其所在目录归组，避免遗漏。
 */
export function buildLibraryFolderTree(
  tracks: TrackMeta[],
  folders: Folder[],
  lang: "zh" | "en" = "zh"
): {
  roots: LibraryFolderNode[];
  byKey: Map<string, LibraryFolderNode>;
  hasCategories: boolean;
} {
  const locale = lang === "en" ? "en" : "zh-CN";
  const cmpName = (a: LibraryFolderNode, b: LibraryFolderNode) =>
    a.name.localeCompare(b.name, locale, { numeric: true, sensitivity: "base" });

  // 按规范化路径长度降序排监控根目录，确保嵌套监控目录优先匹配最深根
  const rootDefs = folders
    .map((f) => ({
      key: normalizeDirPath(f.path),
      fullPath: f.path,
      name: dirBaseName(f.path),
    }))
    .filter((r) => r.key.length > 0)
    .sort((a, b) => b.key.length - a.key.length);

  const byKey = new Map<string, LibraryFolderNode>();
  const rootsMap = new Map<string, LibraryFolderNode>();

  const ensureRoot = (key: string, fullPath: string): LibraryFolderNode => {
    const existing = rootsMap.get(key);
    if (existing) return existing;
    const node: LibraryFolderNode = {
      key,
      fullPath,
      name: dirBaseName(fullPath),
      relPath: "",
      totalCount: 0,
      directCount: 0,
      children: [],
      isRoot: true,
    };
    rootsMap.set(key, node);
    byKey.set(key, node);
    return node;
  };

  for (const r of rootDefs) {
    ensureRoot(r.key, r.fullPath);
  }

  for (const t of tracks) {
    if (t.missing) continue;
    const parentRaw = parentDirOf(t.path);
    const parentKey = normalizeDirPath(parentRaw);
    if (!parentKey) continue;

    // 匹配最深的监控根目录
    const matchedRoot = rootDefs.find((r) => {
      if (parentKey === r.key) return true;
      const prefix = r.key.endsWith("/") ? r.key : `${r.key}/`;
      return parentKey.startsWith(prefix);
    });

    if (!matchedRoot) {
      // 拖入单曲等未归属监控目录的文件：以其直接父目录作为独立根组
      const orphan = ensureRoot(parentKey, parentRaw);
      orphan.directCount++;
      orphan.totalCount++;
      continue;
    }

    const rootNode = ensureRoot(matchedRoot.key, matchedRoot.fullPath);
    rootNode.totalCount++;
    if (parentKey === matchedRoot.key) {
      rootNode.directCount++;
      continue;
    }

    // 按原始路径拆分相对子目录段（保留目录真实大小写）
    const rootClean = matchedRoot.fullPath.replace(/[\\/]+$/, "");
    const rawRel = parentRaw.slice(rootClean.length).replace(/^[\\/]+/, "");
    const segs = rawRel.split(/[\\/]+/).filter(Boolean);

    let curNode = rootNode;
    let curDisplay = rootClean;
    const relParts: string[] = [];

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      curDisplay = joinDisplayPath(curDisplay, seg);
      relParts.push(seg);
      const childKey = normalizeDirPath(curDisplay);

      let child = curNode.children.find((c) => c.key === childKey);
      if (!child) {
        child = {
          key: childKey,
          fullPath: curDisplay,
          name: seg,
          relPath: relParts.join(" / "),
          totalCount: 0,
          directCount: 0,
          children: [],
          isRoot: false,
        };
        curNode.children.push(child);
        byKey.set(childKey, child);
      }
      child.totalCount++;
      if (i === segs.length - 1) {
        child.directCount++;
      }
      curNode = child;
    }
  }

  const sortTree = (nodes: LibraryFolderNode[]) => {
    nodes.sort(cmpName);
    for (const n of nodes) {
      if (n.children.length > 0) sortTree(n.children);
    }
  };

  // 只保留有歌曲的目录节点（空监控目录在设置页管理，资料库分类区聚焦有歌目录）
  const roots = Array.from(rootsMap.values()).filter((r) => r.totalCount > 0);
  sortTree(roots);

  const hasCategories = roots.length > 1 || roots.some((r) => r.children.length > 0);
  return { roots, byKey, hasCategories };
}
