/**
 * 一次性脚本：给 13 个语言包的 common.json 追加缺失的 settings.* / music.* / log.dirSaved 文案。
 *
 * 设计要求：
 * - 只新增，绝不改动既有 162 个 key（文本级插入，不做整体重新序列化，避免无谓 diff）
 * - key 顺序在 13 个语言包之间保持一致，便于比对
 * - 幂等：已存在的 key 跳过
 *
 * 用法：node scripts/add-i18n-keys.mjs
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const localesDir = join(here, "..", "src", "locales");

/** 新增 key 的顺序（13 个语言包共用） */
const KEY_ORDER = [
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

/** 各语言翻译表：数组顺序与 KEY_ORDER 严格对应 */
const TRANSLATIONS = {
  "zh-CN": [
    "语言绑定模式",
    "动态（跟随语言）",
    "锁定",
    "宠物语音朗读",
    "音乐音量",
    "宠物行为",
    "恶作剧阈值",
    "无聊速率",
    "安全监控",
    "启用安全监控",
    "配置数据",
    "导入",
    "粘贴配置 JSON 导入",
    "音乐效果",
    "混响",
    "混响干湿比",
    "循环片段",
    "音高（半音）",
    "播放速度",
    "请先导入音乐，再调节效果",
    "重置效果",
    "日志目录已更新",
  ],
  "zh-TW": [
    "語言綁定模式",
    "動態（跟隨語言）",
    "鎖定",
    "寵物語音朗讀",
    "音樂音量",
    "寵物行為",
    "惡作劇閾值",
    "無聊速率",
    "安全監控",
    "啟用安全監控",
    "設定資料",
    "匯入",
    "貼上設定 JSON 匯入",
    "音樂效果",
    "殘響",
    "殘響乾濕比",
    "循環片段",
    "音高（半音）",
    "播放速度",
    "請先匯入音樂，再調整效果",
    "重設效果",
    "日誌目錄已更新",
  ],
  "en-US": [
    "Language binding mode",
    "Dynamic (follow language)",
    "Locked",
    "Pet voice reading",
    "Music volume",
    "Pet behavior",
    "Mischief threshold",
    "Boredom rate",
    "Security monitoring",
    "Enable security monitoring",
    "Configuration data",
    "Import",
    "Paste configuration JSON to import",
    "Music effects",
    "Reverb",
    "Reverb mix",
    "Loop segment",
    "Pitch (semitones)",
    "Playback rate",
    "Import music first, then adjust the effects",
    "Reset effects",
    "Log directory updated",
  ],
  "ja-JP": [
    "言語バインドモード",
    "動的（言語に追従）",
    "固定",
    "ペットの音声読み上げ",
    "音楽の音量",
    "ペットの行動",
    "いたずらしきい値",
    "退屈度の上昇率",
    "セキュリティ監視",
    "セキュリティ監視を有効化",
    "設定データ",
    "インポート",
    "設定 JSON を貼り付けてインポート",
    "音楽エフェクト",
    "リバーブ",
    "リバーブのミックス",
    "ループ区間",
    "ピッチ（半音）",
    "再生速度",
    "先に音楽をインポートしてからエフェクトを調整してください",
    "エフェクトをリセット",
    "ログディレクトリを更新しました",
  ],
  "ko-KR": [
    "언어 바인딩 모드",
    "동적(언어 따름)",
    "고정",
    "펫 음성 읽기",
    "음악 볼륨",
    "펫 행동",
    "장난 임계값",
    "지루함 증가율",
    "보안 모니터링",
    "보안 모니터링 사용",
    "설정 데이터",
    "가져오기",
    "설정 JSON을 붙여넣어 가져오기",
    "음악 효과",
    "리버브",
    "리버브 믹스",
    "구간 반복",
    "피치(반음)",
    "재생 속도",
    "먼저 음악을 가져온 뒤 효과를 조정하세요",
    "효과 초기화",
    "로그 디렉터리가 업데이트되었습니다",
  ],
  "es-ES": [
    "Modo de vinculación de idioma",
    "Dinámico (sigue el idioma)",
    "Fijado",
    "Lectura de voz de la mascota",
    "Volumen de la música",
    "Comportamiento de la mascota",
    "Umbral de travesuras",
    "Tasa de aburrimiento",
    "Monitorización de seguridad",
    "Activar monitorización de seguridad",
    "Datos de configuración",
    "Importar",
    "Pega el JSON de configuración para importar",
    "Efectos de música",
    "Reverberación",
    "Mezcla de reverberación",
    "Repetir fragmento",
    "Tono (semitonos)",
    "Velocidad de reproducción",
    "Importa música primero y luego ajusta los efectos",
    "Restablecer efectos",
    "Directorio de registros actualizado",
  ],
  "fr-FR": [
    "Mode de liaison de la langue",
    "Dynamique (suit la langue)",
    "Verrouillé",
    "Lecture vocale de l'animal",
    "Volume de la musique",
    "Comportement de l'animal",
    "Seuil de malice",
    "Taux d'ennui",
    "Surveillance de sécurité",
    "Activer la surveillance de sécurité",
    "Données de configuration",
    "Importer",
    "Collez le JSON de configuration pour importer",
    "Effets audio",
    "Réverbération",
    "Mixage de la réverbération",
    "Boucler un segment",
    "Hauteur (demi-tons)",
    "Vitesse de lecture",
    "Importez d'abord de la musique, puis ajustez les effets",
    "Réinitialiser les effets",
    "Dossier de journaux mis à jour",
  ],
  "de-DE": [
    "Sprachbindungsmodus",
    "Dynamisch (folgt der Sprache)",
    "Fixiert",
    "Sprachausgabe des Haustiers",
    "Musiklautstärke",
    "Verhalten des Haustiers",
    "Streichschwelle",
    "Langeweile-Rate",
    "Sicherheitsüberwachung",
    "Sicherheitsüberwachung aktivieren",
    "Konfigurationsdaten",
    "Importieren",
    "Konfigurations-JSON zum Importieren einfügen",
    "Musikeffekte",
    "Hall",
    "Hall-Mix",
    "Abschnitt wiederholen",
    "Tonhöhe (Halbtöne)",
    "Wiedergabegeschwindigkeit",
    "Zuerst Musik importieren, dann Effekte anpassen",
    "Effekte zurücksetzen",
    "Log-Verzeichnis aktualisiert",
  ],
  "ru-RU": [
    "Режим привязки языка",
    "Динамический (следует за языком)",
    "Фиксированный",
    "Озвучивание питомца",
    "Громкость музыки",
    "Поведение питомца",
    "Порог шалостей",
    "Скорость скуки",
    "Мониторинг безопасности",
    "Включить мониторинг безопасности",
    "Данные конфигурации",
    "Импорт",
    "Вставьте JSON конфигурации для импорта",
    "Эффекты музыки",
    "Реверберация",
    "Микс реверберации",
    "Повтор фрагмента",
    "Высота тона (полутона)",
    "Скорость воспроизведения",
    "Сначала импортируйте музыку, затем настраивайте эффекты",
    "Сбросить эффекты",
    "Каталог журналов обновлён",
  ],
  "pt-BR": [
    "Modo de vínculo de idioma",
    "Dinâmico (segue o idioma)",
    "Fixo",
    "Leitura de voz do pet",
    "Volume da música",
    "Comportamento do pet",
    "Limite de travessuras",
    "Taxa de tédio",
    "Monitoramento de segurança",
    "Ativar monitoramento de segurança",
    "Dados de configuração",
    "Importar",
    "Cole o JSON de configuração para importar",
    "Efeitos de música",
    "Reverb",
    "Mixagem do reverb",
    "Repetir trecho",
    "Tom (semitons)",
    "Velocidade de reprodução",
    "Importe a música primeiro e depois ajuste os efeitos",
    "Redefinir efeitos",
    "Diretório de logs atualizado",
  ],
  "th-TH": [
    "โหมดผูกภาษา",
    "ไดนามิก (ตามภาษา)",
    "ล็อก",
    "อ่านออกเสียงของสัตว์เลี้ยง",
    "ระดับเสียงเพลง",
    "พฤติกรรมของสัตว์เลี้ยง",
    "เกณฑ์ความซุกซน",
    "อัตราความเบื่อ",
    "การตรวจสอบความปลอดภัย",
    "เปิดการตรวจสอบความปลอดภัย",
    "ข้อมูลการตั้งค่า",
    "นำเข้า",
    "วาง JSON การตั้งค่าเพื่อนำเข้า",
    "เอฟเฟกต์เพลง",
    "รีเวิร์บ",
    "มิกซ์รีเวิร์บ",
    "วนซ้ำช่วง",
    "ระดับเสียง (เซมิโทน)",
    "ความเร็วในการเล่น",
    "นำเข้าเพลงก่อนแล้วจึงปรับเอฟเฟกต์",
    "รีเซ็ตเอฟเฟกต์",
    "อัปเดตโฟลเดอร์บันทึกแล้ว",
  ],
  "id-ID": [
    "Mode pengikatan bahasa",
    "Dinamis (mengikuti bahasa)",
    "Terkunci",
    "Pembacaan suara hewan",
    "Volume musik",
    "Perilaku hewan",
    "Ambang kenakalan",
    "Laju kebosanan",
    "Pemantauan keamanan",
    "Aktifkan pemantauan keamanan",
    "Data konfigurasi",
    "Impor",
    "Tempel JSON konfigurasi untuk mengimpor",
    "Efek musik",
    "Reverb",
    "Campuran reverb",
    "Ulangi segmen",
    "Nada (semitones)",
    "Kecepatan pemutaran",
    "Impor musik dulu, lalu sesuaikan efek",
    "Setel ulang efek",
    "Direktori log diperbarui",
  ],
  "vi-VN": [
    "Chế độ gắn ngôn ngữ",
    "Động (theo ngôn ngữ)",
    "Cố định",
    "Đọc giọng thú cưng",
    "Âm lượng nhạc",
    "Hành vi thú cưng",
    "Ngưỡng nghịch ngợm",
    "Tốc độ buồn chán",
    "Giám sát bảo mật",
    "Bật giám sát bảo mật",
    "Dữ liệu cấu hình",
    "Nhập",
    "Dán JSON cấu hình để nhập",
    "Hiệu ứng nhạc",
    "Reverb",
    "Trộn reverb",
    "Lặp đoạn",
    "Cao độ (nửa cung)",
    "Tốc độ phát",
    "Nhập nhạc trước rồi chỉnh hiệu ứng",
    "Đặt lại hiệu ứng",
    "Đã cập nhật thư mục nhật ký",
  ],
};

/** 校验翻译表完整性，避免少写导致 key 缺失 */
for (const lang of Object.keys(TRANSLATIONS)) {
  if (TRANSLATIONS[lang].length !== KEY_ORDER.length) {
    throw new Error(`${lang} 翻译条数 ${TRANSLATIONS[lang].length} != ${KEY_ORDER.length}`);
  }
}

const langs = readdirSync(localesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

let totalAdded = 0;
for (const lang of langs) {
  const file = join(localesDir, lang, "common.json");
  const raw = readFileSync(file, "utf8");
  const data = JSON.parse(raw);
  const missing = KEY_ORDER.filter((k) => !(k in data));
  if (missing.length === 0) {
    console.log(`${lang}: 无需变更`);
    continue;
  }
  const table = TRANSLATIONS[lang];
  if (!table) throw new Error(`缺少语言 ${lang} 的翻译表`);
  // 文本级插入：保留既有行与空行分组，只在末尾 `}` 之前追加
  const lines = missing.map((k) => {
    const value = table[KEY_ORDER.indexOf(k)];
    return `  ${JSON.stringify(k)}: ${JSON.stringify(value)}`;
  });
  const trimmed = raw.replace(/\s*$/, "");
  if (!trimmed.endsWith("}")) throw new Error(`${lang}/common.json 结构异常`);
  const body = trimmed.slice(0, -1).replace(/\s*$/, "");
  const next = `${body},\n${lines.join(",\n")}\n}\n`;
  // 先校验结果可解析且既有 key 未丢
  const check = JSON.parse(next);
  for (const k of Object.keys(data)) {
    if (!(k in check)) throw new Error(`${lang}: 既有 key ${k} 丢失`);
  }
  writeFileSync(file, next, "utf8");
  totalAdded += missing.length;
  console.log(`${lang}: 新增 ${missing.length} 个 key`);
}
console.log(`合计新增 ${totalAdded} 条文案`);
