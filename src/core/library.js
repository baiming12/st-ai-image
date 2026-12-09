/**
 * 「名字 → 内容」的小型库：ComfyUI 工作流库、画师串（提示词预设）都用它。
 * 纯函数，不碰 DOM 和存储；调用方负责保存。
 */

export const DEFAULT_NAME = '默认';
export const MAX_NAME = 40;

export function cleanName(value) {
    return String(value ?? '').replace(/[\r\n\t]/g, ' ').trim().slice(0, MAX_NAME);
}

/** 读档：只留合法条目，保证至少有「默认」，active 指向存在的条目。 */
export function normalizeLibrary(items, active, { normalizeItem, blank }) {
    const out = {};
    if (items && typeof items === 'object' && !Array.isArray(items)) {
        for (const [name, value] of Object.entries(items)) {
            const key = cleanName(name);
            const item = normalizeItem(value);
            if (key && item !== null && !Object.hasOwn(out, key)) out[key] = item;
        }
    }
    if (!Object.keys(out).length) out[DEFAULT_NAME] = blank();
    const current = cleanName(active);
    return { items: out, active: Object.hasOwn(out, current) ? current : Object.keys(out)[0] };
}

/** 新名字已被占用时自动加序号：画师串 → 画师串 2 → 画师串 3。 */
export function uniqueName(items, wanted) {
    const base = cleanName(wanted) || '未命名';
    if (!Object.hasOwn(items, base)) return base;
    for (let i = 2; ; i++) {
        const suffix = ` ${i}`;
        const name = `${base.slice(0, MAX_NAME - suffix.length).trimEnd()}${suffix}`;
        if (!Object.hasOwn(items, name)) return name;
    }
}

export function renameItem(items, from, to) {
    const name = cleanName(to);
    if (!name) throw new Error('名字不能为空');
    if (!Object.hasOwn(items, from)) throw new Error('要改名的条目不存在');
    if (name !== from && Object.hasOwn(items, name)) throw new Error(`已经有叫「${name}」的了`);
    // 保持原来的顺序
    return Object.fromEntries(Object.entries(items).map(([k, v]) => [k === from ? name : k, v]));
}

export function deleteItem(items, name) {
    if (Object.keys(items).length <= 1) throw new Error('至少要留一个');
    const next = { ...items };
    delete next[name];
    return next;
}

/**
 * 导入：接受 { 名字: 内容 } 的导出文件，或单个条目（由 single 判断，比如一份 API 格式工作流）。
 * 同名的加序号，不覆盖已有的。返回 { items, added: [新名字] }。
 */
export function importItems(items, text, { normalizeItem, single, fallbackName }) {
    let data;
    try { data = JSON.parse(String(text ?? '')); } catch { throw new Error('文件不是有效的 JSON'); }
    const entries = single?.(data) ? [[fallbackName, data]] : (data && typeof data === 'object' && !Array.isArray(data) ? Object.entries(data) : []);
    const next = { ...items };
    const added = [];
    for (const [name, value] of entries) {
        const item = normalizeItem(value);
        if (item === null) continue;
        const key = uniqueName(next, name);
        next[key] = item;
        added.push(key);
    }
    if (!added.length) throw new Error('文件里没有能导入的内容');
    return { items: next, added };
}

/* ---------- 画师串（提示词预设） ---------- */

export const blankPromptPreset = () => ({ prefix: '', suffix: '', negative: '' });

export const SDWEBUI_BUILTIN_DEFAULT_PRESET = '灵动暗夜厚涂';
export const MODEL_GROUPS = [
    ['all', '全部'],
    ['illustrious', 'Illustrious'],
    ['anima', 'Anima'],
    ['other', '其他'],
];
const VALID_MODEL_GROUPS = new Set(['illustrious', 'anima', 'other']);

const SDWEBUI_COMMON_NEGATIVE = 'low quality, worst quality, normal quality, text, signature, jpeg artifacts, bad anatomy, bad hands, extra fingers, missing fingers, old, early, copyright name, watermark, artist name, futa with female, futanari, skinny, ribs, glowing eyes, neon eyes, overexposed, bright background, white background, flat color, cel shading, thick outlines';
const SDWEBUI_COMMON_SUFFIX = 'chiaroscuro, dramatic rim light, painterly, delicate brushwork, depth of field';
const SDWEBUI_LIGHT_SUFFIX = 'dramatic rim light, painterly, delicate brushwork, depth of field';
const ANIMA_COMMON_NEGATIVE = 'worst quality, low quality, score_1, score_2, score_3, blurry, bad anatomy, bad hands, extra fingers, missing fingers, distorted face, jpeg artifacts, text, watermark, logo, signature, artist name';

export const SDWEBUI_BUILTIN_PRESETS = {
    灵动暗夜厚涂: {
        group: 'illustrious',
        prefix: String.raw`masterpiece, best quality, very aesthetic, absurdres, (ask \(askzy\):0.95), (sho \(sho lmaru\):0.75), (rei \(sanbonzakura\):0.45)`,
        suffix: SDWEBUI_COMMON_SUFFIX,
        negative: SDWEBUI_COMMON_NEGATIVE,
    },
    清冷油画仙气: {
        group: 'illustrious',
        prefix: String.raw`masterpiece, best quality, very aesthetic, absurdres, (ask \(askzy\):1.2), (rei \(sanbonzakura\):0.6), (reoen:0.5)`,
        suffix: SDWEBUI_COMMON_SUFFIX,
        negative: SDWEBUI_COMMON_NEGATIVE,
    },
    软萌通透肉感: {
        group: 'illustrious',
        prefix: String.raw`masterpiece, best quality, very aesthetic, absurdres, (ningen mame:0.9), (sho \(sho lmaru\):0.8), (ke-ta:0.55)`,
        suffix: SDWEBUI_COMMON_SUFFIX,
        negative: SDWEBUI_COMMON_NEGATIVE,
    },
    轻快日系漫感: {
        group: 'illustrious',
        prefix: String.raw`masterpiece, best quality, very aesthetic, absurdres, (anmi:0.85), (shiratama \(shiratamaco\):0.75), (fuzichoco:0.5)`,
        suffix: SDWEBUI_LIGHT_SUFFIX,
        negative: SDWEBUI_COMMON_NEGATIVE,
    },
    锐利高对比御姐: {
        group: 'illustrious',
        prefix: String.raw`masterpiece, best quality, very aesthetic, absurdres, (miv4t:0.9), (dino \(dinoartforame\):0.75), (ask \(askzy\):0.5)`,
        suffix: SDWEBUI_COMMON_SUFFIX,
        negative: SDWEBUI_COMMON_NEGATIVE,
    },
    '[Anima] 暗夜电影厚涂': {
        group: 'anima',
        prefix: String.raw`masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@ask \(askzy\):1.0), (@ciloranko:0.85), (@rei \(sanbonzakura\):0.55)`,
        suffix: 'chiaroscuro, dramatic rim light, painterly, delicate brushwork, depth of field',
        negative: `${ANIMA_COMMON_NEGATIVE}, flat color, overexposed, white background`,
    },
    '[Anima] 清冷油画仙气': {
        group: 'anima',
        prefix: String.raw`masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@ask \(askzy\):1.1), (@rei \(sanbonzakura\):0.75), (@reoen:0.6)`,
        suffix: 'ethereal atmosphere, soft volumetric light, painterly, delicate brushwork, depth of field',
        negative: `${ANIMA_COMMON_NEGATIVE}, flat color, overexposed, harsh shadows`,
    },
    '[Anima] 半厚涂华丽光影': {
        group: 'anima',
        prefix: 'masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@wlop:0.9), (@nixeu:0.75), (@guweiz:0.55)',
        suffix: 'dramatic lighting, glowing particles, cinematic composition, sharp focus, depth of field',
        negative: `${ANIMA_COMMON_NEGATIVE}, flat color, cel shading, chibi`,
    },
    '[Anima] 锐利高对比御姐': {
        group: 'anima',
        prefix: String.raw`masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@miv4t:0.95), (@dino \(dinoartforame\):0.8), (@liduke:0.55)`,
        suffix: 'high contrast, dramatic rim light, crisp details, cinematic lighting',
        negative: `${ANIMA_COMMON_NEGATIVE}, overexposed, washed out, flat color`,
    },
    '[Anima] 软萌通透肉感': {
        group: 'anima',
        prefix: String.raw`masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@ningen mame:0.95), (@ke-ta:0.7), (@hiten \(hitenkei\):0.65)`,
        suffix: 'soft lighting, translucent skin, delicate shading, depth of field',
        negative: `${ANIMA_COMMON_NEGATIVE}, harsh shadows, thick outlines, overexposed`,
    },
    '[Anima] 轻快日系漫感': {
        group: 'anima',
        prefix: String.raw`masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@anmi:0.9), (@shiratama \(shiratamaco\):0.8), (@fuzichoco:0.55)`,
        suffix: 'vibrant colors, soft rim light, delicate brushwork, airy atmosphere',
        negative: `${ANIMA_COMMON_NEGATIVE}, muddy colors, dark murky background, thick outlines`,
    },
    '[Anima] 华丽幻想大场景': {
        group: 'anima',
        prefix: 'masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@torino aqua:0.95), (@rella:0.75), (@fuzichoco:0.6)',
        suffix: 'intricate background, lens flare, ethereal lighting, depth of field',
        negative: `${ANIMA_COMMON_NEGATIVE}, simple background, white background, flat color`,
    },
    '[Anima] 潮流张力赛璐璐': {
        group: 'anima',
        prefix: 'masterpiece, best quality, very aesthetic, score_9, score_8, highres, absurdres, newest, (@mika pikazo:0.85), (@yoneyama mai:0.8), (@morikura en:0.55)',
        suffix: 'dynamic composition, vivid color palette, crisp lineart, anime coloring',
        negative: `${ANIMA_COMMON_NEGATIVE}, dull colors, muddy shading, blurry`,
    },
};

export function inferPresetModelGroup(name, preset) {
    const explicit = String(preset?.group || '').toLowerCase();
    if (VALID_MODEL_GROUPS.has(explicit)) return explicit;
    const title = String(name || '');
    const prefix = String(preset?.prefix || '');
    if (/anima/i.test(title) || /(?:^|[\s,(])@[a-z0-9_]/i.test(prefix)) return 'anima';
    if (/illustrious|sdxl/i.test(title) || SDWEBUI_BUILTIN_PRESETS[title]?.group === 'illustrious') return 'illustrious';
    return 'other';
}

const isPromptPresetEmpty = (p) => !p || (!String(p.prefix ?? '').trim() && !String(p.suffix ?? '').trim() && !String(p.negative ?? '').trim());

/**
 * 为 SD WebUI 补全内置画师串预设（按名称增量合并，不覆盖已有同名预设）。
 * 若当前选中的「默认」画师串为空，自动切换到「灵动暗夜厚涂」。
 */
export function mergeBuiltinSdWebuiPresets(s) {
    const current = readPromptPresets(s, 'sdwebui');
    const items = { ...current.items };
    let changed = !validProfile(s?.promptPresetProfiles?.sdwebui);
    for (const [name, preset] of Object.entries(SDWEBUI_BUILTIN_PRESETS)) {
        if (!Object.hasOwn(items, name)) {
            items[name] = { ...preset };
            changed = true;
        } else if (!items[name].group && preset.group) {
            items[name] = { ...items[name], group: preset.group };
            changed = true;
        }
    }
    let active = current.active;
    if (active === DEFAULT_NAME && isPromptPresetEmpty(items[DEFAULT_NAME]) && Object.hasOwn(items, SDWEBUI_BUILTIN_DEFAULT_PRESET)) {
        active = SDWEBUI_BUILTIN_DEFAULT_PRESET;
        changed = true;
    }
    if (!changed) return s;
    const profiles = { ...(s?.promptPresetProfiles || {}) };
    profiles.sdwebui = { items, active, random: current.random };
    return { ...s, promptPresetProfiles: profiles };
}

/** 解析来自剪贴板/文件的画师串 JSON（兼容 st-ai-image 对象、Android App 数组、st-chatu8 及单条预设）。 */
export function parseImportedPresetsText(text) {
    let data;
    try { data = JSON.parse(String(text ?? '').trim()); } catch { throw new Error('剪贴板/文件内容不是有效的 JSON'); }
    if (data && typeof data === 'object' && !Array.isArray(data) && data.presets) data = data.presets;
    const out = {};
    if (Array.isArray(data)) {
        for (const item of data) {
            const norm = normalizePromptPreset(item);
            if (!norm) continue;
            const key = uniqueName(out, item?.name || DEFAULT_NAME);
            out[key] = norm;
        }
    } else if (data && typeof data === 'object') {
        const isSingle = ['prefix', 'suffix', 'negative', 'fixedPrompt', 'negativePrompt'].some((k) => typeof data[k] === 'string');
        if (isSingle) {
            const norm = normalizePromptPreset(data);
            if (norm) out[cleanName(data.name) || DEFAULT_NAME] = norm;
        } else {
            for (const [name, value] of Object.entries(data)) {
                const norm = normalizePromptPreset(value);
                if (!norm) continue;
                const key = uniqueName(out, name);
                out[key] = norm;
            }
        }
    }
    if (!Object.keys(out).length) throw new Error('未识别到可导入的画师串');
    return out;
}

/* ---------- 可激活 LoRA 触发词 ---------- */

export function normalizeLoraList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seenIds = new Set();
    for (let i = 0; i < list.length; i++) {
        const raw = list[i];
        if (!raw || typeof raw !== 'object') continue;
        const name = cleanName(raw.name);
        const trigger = String(raw.trigger ?? '').trim().slice(0, 2000);
        const loraTag = String(raw.loraTag ?? '').trim().slice(0, 500);
        if (!name || (!trigger && !loraTag)) continue;
        let id = String(raw.id || `lora-${i + 1}`).trim() || `lora-${i + 1}`;
        while (seenIds.has(id)) id = `${id}-${i}`;
        seenIds.add(id);
        out.push({
            id,
            name,
            trigger,
            loraTag,
            position: raw.position === 'suffix' ? 'suffix' : 'prefix',
            enabled: raw.enabled === true,
        });
    }
    return out;
}

export function parseImportedLorasText(text) {
    let data;
    try { data = JSON.parse(String(text ?? '').trim()); } catch { throw new Error('LoRA 内容不是有效的 JSON'); }
    const arr = Array.isArray(data) ? data : (Array.isArray(data?.loras) ? data.loras : (data && typeof data === 'object' ? [data] : []));
    const list = normalizeLoraList(arr);
    if (!list.length) throw new Error('未识别到有效的 LoRA 触发词条目');
    return list;
}

export function normalizePromptPreset(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const pick = (...keys) => String(keys.map((k) => value[k]).find((v) => typeof v === 'string') ?? '').slice(0, 8000);
    // 也认 st-chatu8 的字段名，方便把它导出的预设直接导进来
    const group = String(value.group || '').toLowerCase();
    return {
        prefix: pick('prefix', 'fixedPrompt'),
        suffix: pick('suffix', 'fixedPrompt_end'),
        negative: pick('negative', 'negativePrompt'),
        ...(VALID_MODEL_GROUPS.has(group) ? { group } : {}),
    };
}

/** 换行当逗号，连续的逗号合成一个，去掉首尾逗号；只动分隔符，标签本身（含权重括号）不碰。 */
const cleanTags = (text) => String(text ?? '').replace(/\s*\n\s*/g, ', ').replace(/\s*,(?:\s*,)+/g, ',').replace(/^[\s,]+|[\s,]+$/g, '');
const joinTags = (...parts) => parts.map(cleanTags).filter(Boolean).join(', ');

/** 画师串 + 已激活 LoRA 触发词套到提示词上：前置, 前置LoRA, 描述, 后置LoRA, 后置；负面单独给。 */
export function applyPromptPreset(prompt, preset, loras = []) {
    const p = preset || blankPromptPreset();
    const activeLoras = normalizeLoraList(loras).filter((l) => l.enabled);
    const loraText = (l) => joinTags(l.loraTag, l.trigger);
    const prefixLoras = activeLoras.filter((l) => l.position !== 'suffix').map(loraText);
    const suffixLoras = activeLoras.filter((l) => l.position === 'suffix').map(loraText);
    return { prompt: joinTags(p.prefix, ...prefixLoras, prompt, ...suffixLoras, p.suffix), negative: joinTags(p.negative) };
}

/** 有内容的画师串里随机挑一个；都空着就用当前的。 */
export function pickPromptPreset(items, active, { random = false, rand = Math.random } = {}) {
    if (!random) return items[active] || blankPromptPreset();
    const pool = Object.values(items).filter((p) => p.prefix.trim() || p.suffix.trim() || p.negative.trim());
    return pool.length ? pool[Math.floor(rand() * pool.length)] : (items[active] || blankPromptPreset());
}

/* ---------- ComfyUI 工作流库 ---------- */

/** 工作流按字符串存（和用户贴进来的一样），坏的也先收下，生成时再报错。 */
export function normalizeWorkflowText(value) {
    if (typeof value === 'string') return value.slice(0, 400000);
    if (value && typeof value === 'object') return JSON.stringify(value, null, 2).slice(0, 400000);
    return null;
}

/** 单份 API 格式工作流（每个值都有 class_type），而不是「名字 → 工作流」的导出文件。 */
export const isSingleWorkflow = (data) => !!data && typeof data === 'object' && !Array.isArray(data)
    && Object.values(data).length > 0 && Object.values(data).every((n) => n && typeof n === 'object' && typeof n.class_type === 'string');

/* ---------- 从设置里读（带旧字段迁移） ---------- */

/** 图片设置里的画师串。没存过时把旧的「额外提示词 / 负面提示词」搬进「默认」。 */
export const PROMPT_PRESET_PROVIDERS = ['novelai', 'comfyui', 'sdwebui'];
export const supportsPromptPresets = (provider) => PROMPT_PRESET_PROVIDERS.includes(provider);

function readLegacyPromptPresets(s) {
    const legacy = { [DEFAULT_NAME]: { prefix: s?.extraPrompt || '', suffix: '', negative: s?.negativePrompt || '' } };
    const lib = normalizeLibrary(s?.promptPresets ?? legacy, s?.promptPresetId, { normalizeItem: normalizePromptPreset, blank: blankPromptPreset });
    return { ...lib, random: s?.promptPresetRandom === true };
}

/**
 * ComfyUI 按工作流分开存：键是「comfyui@工作流名」，这个键没存过时回落到接口键「comfyui」。
 * 传进来的 provider 可以是接口名（comfyui 时按当前工作流解析），也可以是已经解析好的键。
 */
export const WORKFLOW_KEY_SEP = '@';
export const baseProvider = (provider) => String(provider ?? '').split(WORKFLOW_KEY_SEP)[0];
export function profileKey(s, provider = s?.imageProvider) {
    if (provider !== 'comfyui') return provider;
    const lib = s?.comfyWorkflows;
    if (!lib || typeof lib !== 'object' || Array.isArray(lib) || !Object.keys(lib).length) return provider; // 还没建工作流库：照旧用接口键
    const { items, active } = readWorkflowLibrary(s?.comfyWorkflows, s?.comfyWorkflowId, s?.comfyWorkflow);
    return active && Object.prototype.hasOwnProperty.call(items, active) ? `comfyui${WORKFLOW_KEY_SEP}${active}` : provider;
}
/** 工作流改名时把它名下的提示词/画师串一起搬到新名字。 */
export function renameWorkflowProfiles(s, from, to) {
    const move = (all) => {
        const a = `comfyui${WORKFLOW_KEY_SEP}${from}`;
        const b = `comfyui${WORKFLOW_KEY_SEP}${to}`;
        if (!all || typeof all !== 'object' || !(a in all) || b in all) return all;
        const { [a]: v, ...rest } = all;
        return { ...rest, [b]: v };
    };
    const prompts = s?.promptProfiles && Object.fromEntries(Object.entries(s.promptProfiles).map(([k, v]) => [k, move(v)]));
    return { ...s, ...(prompts ? { promptProfiles: prompts } : {}), ...(s?.promptPresetProfiles ? { promptPresetProfiles: move(s.promptPresetProfiles) } : {}) };
}

const validProfile = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fromProfile = (saved) => ({ ...normalizeLibrary(saved.items, saved.active, { normalizeItem: normalizePromptPreset, blank: blankPromptPreset }), random: saved.random === true });

/** 每个支持的接口独立读库；旧全局库作为迁移来源，其他接口始终读到空库。 */
export function readPromptPresets(s, provider = s?.imageProvider) {
    const base = baseProvider(provider);
    if (!supportsPromptPresets(base)) return { ...normalizeLibrary(null, '', { normalizeItem: normalizePromptPreset, blank: blankPromptPreset }), random: false };
    const key = profileKey(s, provider);
    const own = s?.promptPresetProfiles?.[key];
    if (validProfile(own)) return fromProfile(own);
    const saved = s?.promptPresetProfiles?.[base];
    if (!validProfile(saved)) return readLegacyPromptPresets(s);
    return fromProfile(saved);
}

/** 首次写入时给三个接口各留一份旧库，之后只改当前接口（ComfyUI 是当前工作流），避免旧内容丢失或互相覆盖。 */
export function writePromptPresets(s, provider, library) {
    if (!supportsPromptPresets(baseProvider(provider))) return s;
    const profiles = { ...(s?.promptPresetProfiles || {}) };
    for (const key of PROMPT_PRESET_PROVIDERS) if (!validProfile(profiles[key])) profiles[key] = readLegacyPromptPresets(s);
    profiles[profileKey(s, provider)] = {
        ...normalizeLibrary(library.items, library.active, { normalizeItem: normalizePromptPreset, blank: blankPromptPreset }),
        random: library.random === true,
    };
    return { ...s, promptPresetProfiles: profiles };
}

export function applyImagePromptPreset(prompt, s, { rand = Math.random } = {}) {
    if (!supportsPromptPresets(s?.imageProvider)) return { prompt, negative: '' };
    const lib = readPromptPresets(s);
    return applyPromptPreset(prompt, pickPromptPreset(lib.items, lib.active, { random: lib.random, rand }), s?.loraTriggers);
}

/** 工作流库。没存过时把旧的单个工作流搬进「默认」。 */
export function readWorkflowLibrary(items, active, legacyText = '') {
    return normalizeLibrary(items ?? { [DEFAULT_NAME]: legacyText || '' }, active, { normalizeItem: normalizeWorkflowText, blank: () => '' });
}
