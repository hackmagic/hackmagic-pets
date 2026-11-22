/**
 * 语言包一致性校验：以 zh-CN 为基准，检查 13 个语言包的 key 集合完全一致，
 * 并校验业务必需的 settings.* / music.* key 在每个语言包中都存在。
 *
 * 用法：node scripts/check-i18n.mjs
 * 退出码：0 全部通过；1 存在缺失或多余 key。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const localesDir = join(here, "..", "src", "locales");
const BASE = "zh-CN";

/** SettingsPanel / 音乐效果控件依赖的必需 key */
const REQUIRED = [
  "settings.bindMode",
  "settings.dynamic",
  "settings.locked",
  "settings.petVoice",
  "settings.volume",
  "settings.behavior",
  "settings.mischief",
  "settings.boredom",
  "settings.security",
  "settings.monitor",
  "settings.data",
  "settings.import",
  "settings.importPlaceholder",
  "music.fx",
  "music.reverb",
  "music.reverbMix",
  "music.loop",
  "music.pitch",
  "music.rate",
  "music.noTrack",
  "music.reset",
  "log.dirSaved",
];

const langs = readdirSync(localesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const packs = new Map();
for (const lang of langs) {
  const data = JSON.parse(readFileSync(join(localesDir, lang, "common.json"), "utf8"));
  packs.set(lang, new Set(Object.keys(data)));
}

const base = packs.get(BASE);
if (!base) {
  console.error(`缺少基准语言包 ${BASE}`);
  process.exit(1);
}

let failed = false;
console.log(`基准 ${BASE}: ${base.size} 个 key，语言数 ${langs.length}`);

for (const lang of langs) {
  const keys = packs.get(lang);
  const missing = [...base].filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !base.has(k));
  const noRequired = REQUIRED.filter((k) => !keys.has(k));
  const ok = missing.length === 0 && extra.length === 0 && noRequired.length === 0;
  if (!ok) failed = true;
  console.log(
    `${lang}: ${keys.size} keys | missing=${missing.length} extra=${extra.length} ` +
      `requiredMissing=${noRequired.length} ${ok ? "OK" : "FAIL"}`,
  );
  if (missing.length) console.log(`  missing: ${missing.join(", ")}`);
  if (extra.length) console.log(`  extra: ${extra.join(", ")}`);
  if (noRequired.length) console.log(`  requiredMissing: ${noRequired.join(", ")}`);
}

// 重复 key 检测（JSON.parse 会静默覆盖，这里用正则粗查）
for (const lang of langs) {
  const raw = readFileSync(join(localesDir, lang, "common.json"), "utf8");
  const found = [...raw.matchAll(/^\s*"([^"]+)"\s*:/gm)].map((m) => m[1]);
  const dup = found.filter((k, i) => found.indexOf(k) !== i);
  if (dup.length) {
    failed = true;
    console.log(`${lang}: 重复 key ${[...new Set(dup)].join(", ")}`);
  }
}

console.log(failed ? "结果：FAIL" : "结果：全部语言 key 集合一致，必需 key 齐全");
process.exit(failed ? 1 : 0);
