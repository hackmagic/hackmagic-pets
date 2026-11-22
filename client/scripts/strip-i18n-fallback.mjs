// 一次性脚本：去掉 SettingsPanel 中 t("settings.*") ?? "中文兜底" 的无效兜底
// 原因：i18next 缺 key 时返回 key 字符串（永不为 null/undefined），?? 永不生效；
// 且 13 个 settings.* key 已在全部 13 个语言包中补齐，兜底已无必要。
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../src/ui/SettingsPanel.tsx", import.meta.url);
const src = readFileSync(file, "utf8");
const re = /\{t\("(settings\.[A-Za-z]+)"\) \?\? "[^"]*"\}/g;
const hits = src.match(re) ?? [];
const out = src.replace(re, (_m, key) => `{t("${key}")}`);
writeFileSync(file, out, "utf8");
console.log(`替换 ${hits.length} 处无效兜底`);
for (const h of hits) console.log("  -", h);
