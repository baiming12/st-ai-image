/**
 * 图片页的「画师串」（按模型分组 + 剪贴板互导）与「激活 LoRA 触发词」模块。
 * 生成时拼成「画师前置, 前置LoRA, 描述, 后置LoRA, 画师后置」，负面单独给。
 */
import {
    DEFAULT_NAME, MODEL_GROUPS, blankPromptPreset, cleanName, deleteItem, importItems, inferPresetModelGroup,
    normalizeLoraList, normalizePromptPreset, parseImportedLorasText, parseImportedPresetsText,
    profileKey, readPromptPresets, renameItem, uniqueName, writePromptPresets,
} from '../core/library.js';
import { notify } from '../core/notify.js';
import { getSettings, peekSettings, saveSettings } from '../settings.js';
import { el, helpBox } from './dom.js';
import { createLibraryControl } from './library-control.js';

const FIELDS = [
    ['prefix', '前置正面（画师串、画风、质量词，放在描述前面）', 'artist:xxx, artist:yyy, masterpiece, best quality'],
    ['suffix', '后置正面（放在描述后面）', 'highly detailed, 8k'],
    ['negative', '负面提示词', 'lowres, bad anatomy, blurry'],
];

let mounted = null;
export const flushPromptPresetEdits = () => mounted?.flush();
export const refreshPromptPresets = () => mounted?.refresh();
export const setPromptPresetModelFilter = (group, opts) => mounted?.setModelFilter?.(group, opts);

async function copyToClipboard(text) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch { /* fallback below */ }
    try {
        const ta = el('textarea', { value: text });
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.append(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch {
        return false;
    }
}

async function readFromClipboard() {
    try {
        if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
    } catch { /* user can paste manually */ }
    return '';
}

export function mountPromptPresets(root) {
    if (!root || root.dataset.mounted) return;
    root.dataset.mounted = '1';
    let modelFilter = 'all';

    const read = () => readPromptPresets(peekSettings());
    const save = async (library, provider = peekSettings().imageProvider) => {
        await saveSettings(writePromptPresets(await getSettings(), provider, library));
    };

    const filteredNames = () => {
        const lib = read();
        const all = Object.keys(lib.items);
        if (modelFilter === 'all') return all;
        const matched = all.filter((name) => inferPresetModelGroup(name, lib.items[name]) === modelFilter);
        // 若当前选中项不在筛选结果里，也把它带上避免下拉框显示空白
        if (lib.active && all.includes(lib.active) && !matched.includes(lib.active)) {
            return matched.length ? [lib.active, ...matched] : [lib.active];
        }
        return matched.length ? matched : all;
    };

    const areas = Object.fromEntries(FIELDS.map(([key, , placeholder]) => [key, el('textarea', {
        id: `st_ai_prompt_preset_${key}`, class: 'st_ai_textarea', rows: 2, maxlength: 8000, placeholder,
    })]));

    const groupSelect = el('select', { id: 'st_ai_prompt_preset_group', class: 'st_ai_input st_ai_select_sm', 'aria-label': '画师串所属模型分组' },
        MODEL_GROUPS.filter(([k]) => k !== 'all').map(([k, label]) => el('option', { value: k, text: label })));

    const show = () => {
        const lib = read();
        const cur = lib.items[lib.active];
        for (const [key, node] of Object.entries(areas)) node.value = cur?.[key] ?? '';
        groupSelect.value = inferPresetModelGroup(lib.active, cur);
        random.checked = lib.random;
        renderModelTabs();
        renderLoraSection();
    };

    // 输入先攒着；切换/新建/删除前先 flush，免得写进新选中的那个
    let timer = null;
    let pending = null;
    const currentDraft = () => ({
        ...Object.fromEntries(Object.keys(areas).map((key) => [key, areas[key].value])),
        group: groupSelect.value,
    });
    const flush = async () => {
        if (!pending) return;
        clearTimeout(timer);
        timer = null;
        const edit = pending;
        pending = null;
        const lib = readPromptPresets(await getSettings(), edit.provider);
        await save({ ...lib, items: { ...lib.items, [edit.active]: edit.current } }, edit.provider);
    };
    const scheduleFlush = () => {
        clearTimeout(timer);
        pending = { provider: profileKey(peekSettings()), active: read().active, current: currentDraft() };
        timer = setTimeout(flush, 400);
    };
    for (const node of Object.values(areas)) node.addEventListener('input', scheduleFlush);
    groupSelect.addEventListener('change', async () => {
        scheduleFlush();
        await flush();
        control.render();
        renderModelTabs();
    });

    /* ---------- 按模型筛选画师串 ---------- */
    const modelTabs = el('div', { class: 'st_ai_model_tabs', role: 'tablist' });
    const renderModelTabs = () => {
        const lib = read();
        const allNames = Object.keys(lib.items);
        const counts = { all: allNames.length, illustrious: 0, anima: 0, other: 0 };
        for (const name of allNames) counts[inferPresetModelGroup(name, lib.items[name])]++;
        modelTabs.replaceChildren(...MODEL_GROUPS.map(([key, label]) => el('button', {
            type: 'button',
            class: `st_ai_model_tab${modelFilter === key ? ' is_active' : ''}`,
            text: `${label} (${counts[key] ?? 0})`,
            onclick: async () => {
                await setModelFilter(key, { selectFirst: key !== 'all' });
            },
        })));
    };

    async function setModelFilter(nextGroup, { selectFirst = false } = {}) {
        await flush();
        modelFilter = MODEL_GROUPS.some(([k]) => k === nextGroup) ? nextGroup : 'all';
        if (selectFirst && modelFilter !== 'all') {
            const lib = read();
            const curGroup = inferPresetModelGroup(lib.active, lib.items[lib.active]);
            if (curGroup !== modelFilter) {
                const first = Object.keys(lib.items).find((name) => inferPresetModelGroup(name, lib.items[name]) === modelFilter);
                if (first) await save({ ...lib, active: first });
            }
        }
        control.render();
        show();
    }

    /* ---------- 剪贴板导入/导出面板 ---------- */
    const clipArea = el('textarea', {
        id: 'st_ai_preset_clip_input',
        class: 'st_ai_textarea st_ai_code',
        rows: 3,
        placeholder: '在此粘贴画师串 JSON（支持本插件与 Anima 提示词 App 双向互导）',
    });
    const clipPanel = el('div', { class: 'st_ai_clip_panel', hidden: true }, [
        clipArea,
        el('div', { class: 'st_ai_inline_row st_ai_library_actions' }, [
            el('button', {
                type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '读取剪贴板',
                onclick: async () => {
                    const text = await readFromClipboard();
                    if (!text) return control.say('浏览器限制自动读取剪贴板，请直接长按上方输入框粘贴', true);
                    clipArea.value = text;
                    control.say('已读入剪贴板内容，点「确认导入」生效');
                },
            }),
            el('button', {
                type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '确认导入',
                onclick: async () => {
                    try {
                        const parsed = parseImportedPresetsText(clipArea.value);
                        await flush();
                        const lib = read();
                        const nextItems = { ...lib.items };
                        const added = [];
                        for (const [name, preset] of Object.entries(parsed)) {
                            const key = uniqueName(nextItems, name);
                            nextItems[key] = preset;
                            added.push(key);
                        }
                        await save({ ...lib, items: nextItems, active: added[0] });
                        clipArea.value = '';
                        clipPanel.hidden = true;
                        control.render();
                        show();
                        control.say(`已从剪贴板导入 ${added.length} 套：${added.join('、')}`);
                        notify.success(`已导入 ${added.length} 套画师串`);
                    } catch (e) {
                        control.say(e.message || String(e), true);
                    }
                },
            }),
            el('button', {
                type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '收起',
                onclick: () => { clipPanel.hidden = true; },
            }),
        ]),
    ]);

    const clipBar = el('div', { class: 'st_ai_inline_row st_ai_library_actions' }, [
        el('button', {
            type: 'button', id: 'st_ai_preset_clip_copy_one', class: 'st_ai_btn st_ai_library_btn', text: '复制当前',
            title: '把当前画师串 JSON 复制到剪贴板',
            onclick: async () => {
                await flush();
                const lib = read();
                const payload = { [lib.active]: lib.items[lib.active] };
                const ok = await copyToClipboard(JSON.stringify(payload, null, 2));
                if (ok) { control.say(`已复制画师串「${lib.active}」到剪贴板`); notify.success('已复制到剪贴板'); }
                else control.say('复制失败，请检查剪贴板权限', true);
            },
        }),
        el('button', {
            type: 'button', id: 'st_ai_preset_clip_copy_all', class: 'st_ai_btn st_ai_library_btn', text: '复制全部',
            title: '把当前接口全部画师串 JSON 复制到剪贴板（可粘贴到 Anima 提示词 App）',
            onclick: async () => {
                await flush();
                const lib = read();
                const ok = await copyToClipboard(JSON.stringify(lib.items, null, 2));
                if (ok) { control.say(`已复制全部 ${Object.keys(lib.items).length} 套画师串到剪贴板`); notify.success('已复制全部画师串'); }
                else control.say('复制失败，请检查剪贴板权限', true);
            },
        }),
        el('button', {
            type: 'button', id: 'st_ai_preset_clip_import', class: 'st_ai_btn st_ai_library_btn', text: '剪贴板导入',
            title: '从剪贴板粘贴画师串 JSON 导入',
            onclick: () => {
                clipPanel.hidden = !clipPanel.hidden;
                if (!clipPanel.hidden) clipArea.focus();
            },
        }),
    ]);

    const random = el('input', { type: 'checkbox', id: 'st_ai_prompt_preset_random' });
    random.checked = read().random;
    random.addEventListener('change', async () => {
        const checked = random.checked;
        const provider = profileKey(peekSettings());
        await flush();
        await save({ ...readPromptPresets(await getSettings(), provider), random: checked }, provider);
    });

    const control = createLibraryControl({
        id: 'st_ai_prompt_preset', noun: '画师串',
        names: filteredNames,
        active: () => read().active,
        onSelect: async (name) => { await flush(); await save({ ...read(), active: name }); show(); },
        onCreate: async (name, copy) => {
            await flush();
            const lib = read();
            const key = uniqueName(lib.items, name);
            const fallbackGroup = modelFilter === 'all' ? 'other' : modelFilter;
            const created = copy
                ? { ...lib.items[lib.active] }
                : { ...blankPromptPreset(), group: fallbackGroup };
            await save({ ...lib, items: { ...lib.items, [key]: created }, active: key });
            show();
        },
        onRename: async (from, to) => { await flush(); const lib = read(); await save({ ...lib, items: renameItem(lib.items, from, to), active: cleanName(to) }); show(); },
        onDelete: async (name) => {
            clearTimeout(timer);
            timer = null;
            pending = null;
            const lib = read();
            const items = deleteItem(lib.items, name);
            await save({ ...lib, items, active: Object.keys(items)[0] });
            show();
        },
        onImport: async (text) => {
            await flush();
            const parsed = parseImportedPresetsText(text);
            const lib = read();
            const nextItems = { ...lib.items };
            const added = [];
            for (const [name, preset] of Object.entries(parsed)) {
                const key = uniqueName(nextItems, name);
                nextItems[key] = preset;
                added.push(key);
            }
            await save({ ...lib, items: nextItems, active: added[0] });
            show();
            return added;
        },
        onExport: () => ({ fileName: 'st-ai-image-画师串.json', data: read().items }),
    });

    /* ---------- 激活 LoRA 触发词模块 ---------- */
    const loraChips = el('div', { class: 'st_ai_lora_chips', id: 'st_ai_lora_chips' });
    const loraListEl = el('div', { class: 'st_ai_lora_list' });
    const loraStatus = el('p', { class: 'st_ai_speech_hint' });
    const loraNameInput = el('input', { type: 'text', class: 'st_ai_input', maxlength: 40, placeholder: 'LoRA 名称（如：银狐角色 / 丝袜质感）' });
    const loraTriggerInput = el('input', { type: 'text', class: 'st_ai_input', placeholder: '触发词（勾选后自动插入，如：white fox ears, fluffy tail）' });
    const loraTagInput = el('input', { type: 'text', class: 'st_ai_input st_ai_code', placeholder: '可选 <lora:文件名:0.8>（Nightmare Mobile 留空即可）' });
    const loraPosSelect = el('select', { class: 'st_ai_input st_ai_select_sm' }, [
        el('option', { value: 'prefix', text: '前置（画师串后）' }),
        el('option', { value: 'suffix', text: '后置（描述后）' }),
    ]);
    const loraClipArea = el('textarea', { class: 'st_ai_textarea st_ai_code', rows: 2, placeholder: '粘贴 LoRA JSON 列表导入' });
    const loraClipBox = el('div', { class: 'st_ai_clip_panel', hidden: true }, [
        loraClipArea,
        el('div', { class: 'st_ai_inline_row st_ai_library_actions' }, [
            el('button', {
                type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '读取剪贴板',
                onclick: async () => {
                    const t = await readFromClipboard();
                    if (!t) return (loraStatus.textContent = '请手动长按粘贴 LoRA JSON');
                    loraClipArea.value = t;
                },
            }),
            el('button', {
                type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '确认导入 LoRA',
                onclick: async () => {
                    try {
                        const imported = parseImportedLorasText(loraClipArea.value);
                        const cur = normalizeLoraList((await getSettings()).loraTriggers);
                        const existingNames = new Set(cur.map((l) => l.name));
                        let added = 0;
                        for (const item of imported) {
                            if (existingNames.has(item.name)) continue;
                            cur.push({ ...item, id: `lora-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
                            existingNames.add(item.name);
                            added++;
                        }
                        await saveLoras(cur);
                        loraClipArea.value = '';
                        loraClipBox.hidden = true;
                        loraStatus.textContent = `已导入 ${added} 个 LoRA 触发词`;
                        notify.success(`已导入 ${added} 个 LoRA`);
                    } catch (e) {
                        loraStatus.textContent = e.message || String(e);
                    }
                },
            }),
            el('button', { type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '收起', onclick: () => { loraClipBox.hidden = true; } }),
        ]),
    ]);

    async function saveLoras(nextList) {
        const s = await getSettings();
        await saveSettings({ ...s, loraTriggers: normalizeLoraList(nextList) });
        renderLoraSection();
    }

    function renderLoraSection() {
        const list = normalizeLoraList(peekSettings().loraTriggers);
        if (!list.length) {
            loraChips.replaceChildren(el('span', { class: 'st_ai_speech_hint', text: '暂无 LoRA 触发词，展开下方「管理 LoRA」添加；勾选后生图时自动插入触发词。' }));
        } else {
            loraChips.replaceChildren(...list.map((item) => el('button', {
                type: 'button',
                class: `st_ai_lora_chip${item.enabled ? ' is_active' : ''}`,
                title: [item.loraTag, item.trigger].filter(Boolean).join(', '),
                text: `${item.enabled ? '✓ ' : ''}${item.name}`,
                onclick: async () => {
                    const updated = normalizeLoraList((await getSettings()).loraTriggers).map((x) => (
                        x.id === item.id ? { ...x, enabled: !x.enabled } : x
                    ));
                    await saveLoras(updated);
                },
            })));
        }

        loraListEl.replaceChildren(...list.map((item) => el('div', { class: 'st_ai_lora_row' }, [
            el('div', { class: 'st_ai_lora_info' }, [
                el('strong', { text: `${item.name}（${item.position === 'suffix' ? '后置' : '前置'}）` }),
                el('div', { class: 'st_ai_speech_hint', text: [item.loraTag, item.trigger].filter(Boolean).join(', ') }),
            ]),
            el('button', {
                type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '删除',
                onclick: async () => {
                    const updated = normalizeLoraList((await getSettings()).loraTriggers).filter((x) => x.id !== item.id);
                    await saveLoras(updated);
                },
            }),
        ])));
    }

    const loraBlock = el('div', { class: 'st_ai_lora_block' }, [
        el('div', { class: 'st_ai_inline_row' }, [
            el('strong', { class: 'st_ai_lora_title', text: '激活 LoRA 触发词（可多选，勾选自动插入）' }),
        ]),
        loraChips,
        el('details', { class: 'st_ai_help st_ai_lora_details' }, [
            el('summary', { text: '管理 LoRA 触发词 / 剪贴板同步' }),
            el('div', { class: 'st_ai_lora_form' }, [
                loraNameInput,
                loraTriggerInput,
                loraTagInput,
                el('div', { class: 'st_ai_inline_row' }, [
                    loraPosSelect,
                    el('button', {
                        type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '+ 添加 LoRA',
                        onclick: async () => {
                            const name = cleanName(loraNameInput.value);
                            const trigger = loraTriggerInput.value.trim();
                            const loraTag = loraTagInput.value.trim();
                            if (!name || (!trigger && !loraTag)) {
                                loraStatus.textContent = '请填写 LoRA 名称和触发词（或 <lora> 标签）';
                                return;
                            }
                            const cur = normalizeLoraList((await getSettings()).loraTriggers);
                            cur.push({
                                id: `lora-${Date.now()}`,
                                name,
                                trigger,
                                loraTag,
                                position: loraPosSelect.value === 'suffix' ? 'suffix' : 'prefix',
                                enabled: true,
                            });
                            await saveLoras(cur);
                            loraNameInput.value = '';
                            loraTriggerInput.value = '';
                            loraTagInput.value = '';
                            loraStatus.textContent = `已添加并激活「${name}」`;
                        },
                    }),
                ]),
                el('div', { class: 'st_ai_inline_row st_ai_library_actions' }, [
                    el('button', {
                        type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '复制 LoRA 列表',
                        onclick: async () => {
                            const list = normalizeLoraList((await getSettings()).loraTriggers);
                            const ok = await copyToClipboard(JSON.stringify(list, null, 2));
                            loraStatus.textContent = ok ? `已复制 ${list.length} 条 LoRA 到剪贴板` : '复制失败';
                        },
                    }),
                    el('button', {
                        type: 'button', class: 'st_ai_btn st_ai_library_btn', text: '剪贴板导入 LoRA',
                        onclick: () => { loraClipBox.hidden = !loraClipBox.hidden; },
                    }),
                ]),
                loraClipBox,
                loraStatus,
                loraListEl,
            ]),
        ]),
    ]);

    root.replaceChildren(el('div', { class: 'st_ai_prompt_presets' }, [
        modelTabs,
        control.node,
        clipBar,
        clipPanel,
        el('div', { class: 'st_ai_inline_row st_ai_group_row' }, [
            el('label', { for: groupSelect.id, class: 'st_ai_speech_hint', text: '所属模型分组：' }),
            groupSelect,
        ]),
        ...FIELDS.map(([key, label]) => el('div', { class: 'st_ai_field st_ai_prompt_textarea_field' }, [el('label', { for: areas[key].id, text: label }), areas[key]])),
        el('label', { class: 'st_ai_checkbox' }, [random, el('span', { text: '每张图随机用一个画师串（只从有内容的里面挑）' })]),
        loraBlock,
        helpBox('画师串支持按模型（Illustrious / Anima / 其他）分组筛选，并可通过剪贴板与 Anima 提示词 App 双向互导；下方勾选的 LoRA 触发词会在生图时自动并入正面提示词。'),
    ]));
    mounted = {
        flush,
        setModelFilter,
        refresh: () => { control.render(); show(); },
    };
    show();
}
