/**
 * 聊天正文扫描器：把 [image]提示词[/image] 换成生成按钮，把 [st-ai-image id=".."] 换成图片。
 *
 * 为什么这么绕：ST 渲染 markdown 后，一个标签可能被拆到多个文本节点里，
 * 所以先把所有文本节点拼起来做匹配，再把匹配区间映射回各节点做替换。
 */
import { EXT_ID, IMAGE_REQUEST_SOURCE, LIMITS } from '../core/constants.js';
import { log } from '../core/notify.js';
import {
    getImageRequestPrompt, hasInlineRenderableTag,
    parseInlineImageMarker, shouldProcessInlineText,
} from '../core/text.js';
import { getSettings, peekSettings } from '../settings.js';
import { getMessageElement, getMessageIdFromElement } from '../st/chat-dom.js';
import { onStEvents, setExtensionPrompt } from '../st/context.js';
import { readMediaSettings, renderVoicePrompt } from '../media/media-settings.js';
import { readSectionPrompt } from '../media/prompt-profiles.js';
import { MEDIA_TAG_SOURCE, normalizeMediaText, parseMediaTag } from '../media/tags.js';
import { createMediaElement } from './media.js';
import { createInlineGenerateButton, createInlineImageWrapper } from './render.js';

const RENDERABLE_SOURCE = `${IMAGE_REQUEST_SOURCE}|\\[st-ai-image\\b[^\\]]*\\]|${MEDIA_TAG_SOURCE}`;
const MEDIA_SECTION = { audio: 'speech', video: 'video' };
const RECHECK_DELAY_MS = 1000;
const BURST_DELAYS_MS = [0, 300, 800, 2000, 5000];

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'NOSCRIPT', 'TEXTAREA', 'TEMPLATE']);
const REASONING_TAGS = new Set(['THINK', 'THINKING', 'THOUGHT', 'COT', 'REASONING', 'SCRATCHPAD']);
const REASONING_CLASS_RE = /(?:^|[\s_-])(?:mes_reasoning(?:_details)?|reasoning(?:_[\w-]+)?|think(?:ing)?|thought|cot)(?:$|[\s_-])/i;
const REASONING_DATA_RE = /^(?:think|thinking|thought|reasoning|cot)$/i;
const REASONING_SUMMARY_RE = /^\s*(?:thinking|thought(?:\s+for\b.*)?|thoughts|reasoning|chain\s*of\s*thought|cot|思考(?:过程|中)?|思维链|深度思考|推理(?:过程)?)(?:\s*[:：.…·\-—(（\d].*)?$/i;
const RENDERED_SELECTOR = '.st_ai_media, .st_gpt_inline_img_wrap, .st_gpt_inline_gen, [data-st-ai-rendered="1"]';
const OWN_UI_SELECTOR = `#st_gpt_image_panel, .st_ai_panel, #st_gpt_image_preview, #st_gpt_prompt_modal, .st_ai_modal, ${RENDERED_SELECTOR}`;

let observer = null;
let observedTarget = null;
let scanTimer = null;
let recheckTimer = null;
let intervalId = null;
let intervalStopAt = 0;
let eventsBound = false;
const burstTimers = new Set();

/**
 * 判断元素是否为真正的思维链 / 推理折叠块。
 * 普通的 <details>（例如状态栏、变量面板、折叠剧情块）不会被误判跳过。
 */
export function isReasoningElement(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (REASONING_TAGS.has(tag)) return true;
    if (el.classList?.contains('mes_reasoning')
        || el.classList?.contains('mes_reasoning_details')
        || el.classList?.contains('reasoning_content')) {
        return true;
    }
    if (el.hasAttribute?.('data-reasoning') || el.hasAttribute?.('data-cot')) return true;
    const dataRole = String(el.getAttribute?.('data-type') || el.getAttribute?.('data-role') || '').trim();
    if (dataRole && REASONING_DATA_RE.test(dataRole)) return true;
    const className = typeof el.className === 'string' ? el.className : '';
    if (className && REASONING_CLASS_RE.test(className)) return true;
    if (tag === 'DETAILS') {
        const summary = [...(el.children || [])].find((child) => String(child.tagName || '').toUpperCase() === 'SUMMARY');
        if (summary) {
            const label = String(summary.textContent || '')
                .replace(/^[\s\p{Emoji_Presentation}\p{Extended_Pictographic}▶▸►▼▾•·\-—\[\]【】()（）]+/u, '')
                .trim();
            if (label && REASONING_SUMMARY_RE.test(label)) return true;
        }
    }
    return false;
}

/** 判断节点是否位于真正的思维链块内部。 */
export function isInsideReasoningBlock(node) {
    let cur = node?.nodeType === ELEMENT_NODE ? node : node?.parentElement;
    while (cur) {
        if (isReasoningElement(cur)) return true;
        cur = cur.parentElement;
    }
    return false;
}

/** TreeWalker 节点过滤：跳过脚本/样式/代码/已渲染控件及真正的思维链块。 */
function shouldSkipElement(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (SKIP_TAGS.has(tag)) return true;
    if (el.dataset?.stAiRendered === '1' || el.matches?.(RENDERED_SELECTOR)) return true;
    return isReasoningElement(el);
}

/** 使用 TreeWalker 递归收集可替换的文本节点（支持嵌套在自定义 XML 标签或状态栏混排中的文本）。 */
function collectScannableTextNodes(root) {
    const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
            acceptNode(current) {
                if (current.nodeType === ELEMENT_NODE) {
                    return shouldSkipElement(current)
                        ? NodeFilter.FILTER_REJECT
                        : NodeFilter.FILTER_SKIP;
                }
                return current.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
            },
        },
        false,
    );
    const nodes = [];
    let current;
    while ((current = walker.nextNode()) !== null) {
        nodes.push(current);
    }
    return nodes;
}

/**
 * 处理一个 .mes_text 元素。
 * @param {boolean} allowImageRequests 关掉扩展时未生成的标签保持原样文本，不给按钮
 * 语音/视频标签：已生成（带 src）的总是渲染成播放器；未生成的只在对应功能开启时给按钮。
 */
export function processMessageElement(node, { allowImageRequests = true } = {}) {
    if (!node) return false;
    const modeKey = allowImageRequests ? '1' : '0';
    const text = node.textContent || '';
    if (node.dataset.stGptProcessed === '1'
        && node.dataset.stGptMode === modeKey
        && node.dataset.stGptText === text) {
        return false; // 渲染后的内容和模式均未变化，跳过重复扫描
    }
    delete node.dataset.stGptProcessed;
    if (!hasInlineRenderableTag(text)) return false; // 廉价预筛

    const re = new RegExp(RENDERABLE_SOURCE, 'gi');
    if (!re.test(text)) return false;
    re.lastIndex = 0;

    const nodes = collectScannableTextNodes(node);
    if (!nodes.length) {
        node.dataset.stGptProcessed = '1';
        node.dataset.stGptMode = modeKey;
        node.dataset.stGptText = text;
        return false;
    }

    const fullText = nodes.map((n) => n.textContent).join('');
    const messageId = getMessageIdFromElement(node);

    const ranges = [];
    let offset = 0;
    for (const textNode of nodes) {
        ranges.push({ node: textNode, start: offset, end: offset + textNode.textContent.length });
        offset += textNode.textContent.length;
    }

    const matches = [];
    const mediaSeen = new Map(); // 同类型同文字的标签按出现顺序编号，写回时靠它定位原文
    const renderedMedia = [...node.querySelectorAll('.st_ai_media')].map((wrapper) => ({
        wrapper, info: parseMediaTag(wrapper.dataset.tag),
    }));
    const settings = peekSettings();
    let m;
    while ((m = re.exec(fullText)) !== null) {
        const media = parseMediaTag(m[0]);
        if (media) {
            const seenKey = `${media.kind}#${normalizeMediaText(media.text)}`;
            const seen = mediaSeen.get(seenKey) || 0;
            const startNode = ranges.find(({ start, end }) => m.index >= start && m.index < end)?.node;
            const renderedBefore = renderedMedia.filter(({ wrapper, info }) => info
                && `${info.kind}#${normalizeMediaText(info.text)}` === seenKey
                && startNode && (wrapper.compareDocumentPosition(startNode) & 4)).length;
            const ordinal = seen + renderedBefore;
            mediaSeen.set(seenKey, seen + 1);
            const allowed = media.src || (allowImageRequests && readMediaSettings(settings, MEDIA_SECTION[media.kind]).enabled);
            if (!allowed) continue;
            const replacement = createMediaElement(m[0], messageId, ordinal);
            if (replacement?.nodeType === ELEMENT_NODE && replacement.dataset) replacement.dataset.stAiRendered = '1';
            matches.push({ start: m.index, end: re.lastIndex, replacement });
            continue;
        }
        const prompt = getImageRequestPrompt(m);
        if (prompt && !allowImageRequests) continue;
        const replacement = prompt
            ? createInlineGenerateButton(prompt, m[0], messageId)
            : createInlineImageWrapper(parseInlineImageMarker(m[0]));
        if (replacement?.nodeType === ELEMENT_NODE && replacement.dataset) replacement.dataset.stAiRendered = '1';
        matches.push({ start: m.index, end: re.lastIndex, replacement });
    }
    if (!matches.length) {
        node.dataset.stGptProcessed = '1';
        node.dataset.stGptMode = modeKey;
        node.dataset.stGptText = text;
        return false;
    }

    for (const { node: textNode, start: nodeStart, end: nodeEnd } of ranges) {
        const hits = matches.filter(({ start, end }) => start < nodeEnd && end > nodeStart);
        if (!hits.length) continue;

        const frag = document.createDocumentFragment();
        const local = textNode.textContent;
        let cursor = 0;

        for (const { start, end, replacement } of hits) {
            const localStart = Math.max(0, start - nodeStart);
            const localEnd = Math.min(local.length, end - nodeStart);
            if (localStart > cursor) frag.append(local.slice(cursor, localStart));
            // 跨节点的匹配只在起始节点插入替换元素，后续节点只负责吃掉剩余文本
            if (start >= nodeStart && start < nodeEnd) frag.append(replacement);
            cursor = localEnd;
        }
        if (cursor < local.length) frag.append(local.slice(cursor));
        textNode.parentNode?.replaceChild(frag, textNode);
    }

    node.dataset.stGptProcessed = '1';
    node.dataset.stGptMode = modeKey;
    // 缓存替换后的文字。宿主或状态栏脚本可能保留元素并重绘原文；
    // 若缓存原文，就会误认为已处理，让恢复出来的标签一直留在正文里。
    node.dataset.stGptText = node.textContent || '';
    return true;
}

export function processMessageById(messageId, { allowImageRequests = false } = {}) {
    const node = getMessageElement(messageId);
    if (!node) return false;
    return processMessageElement(node, { allowImageRequests });
}

/** 优先 .mes_text；只有整条 .mes 里的标签不在 .mes_text 内时才处理 .mes。 */
function getScanTargets() {
    const chatRoot = document.getElementById('chat');
    const roots = chatRoot
        ? [...chatRoot.querySelectorAll('.mes_text, .mes')]
        : [...document.querySelectorAll('.mes_text, .mes')];
    return roots.filter((node) => {
        if (!node?.textContent || !hasInlineRenderableTag(node.textContent)) return false;
        if (!node.classList?.contains('mes')) return true;
        const inner = node.querySelector('.mes_text');
        return !(inner?.textContent && hasInlineRenderableTag(inner.textContent));
    });
}

export async function scanInlineMessages() {
    ensureObserver();
    const settings = await getSettings();
    let changed = false;
    for (const node of getScanTargets()) {
        if (shouldProcessInlineText(node.textContent, settings)) {
            if (processMessageElement(node, { allowImageRequests: !!settings.enabled })) {
                changed = true;
            }
        }
    }
    return changed;
}

export function scheduleScan(delay = LIMITS.scanDebounceMs) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => { scanTimer = null; scanInlineMessages(); }, delay);
}

/** 针对 TauriTavern 扩展/状态栏脚本延迟重绘 DOM 的防抖复检。 */
function scheduleRecheck(delay = RECHECK_DELAY_MS) {
    if (recheckTimer) clearTimeout(recheckTimer);
    recheckTimer = setTimeout(() => { recheckTimer = null; scanInlineMessages(); }, delay);
}

/**
 * ST / TauriTavern 会在生成结束后多次重渲染消息（含状态栏/变量脚本二次重绘），
 * 所以事件触发时打一串扫描 + 一段时间的轮询兜底。
 */
export function scanBurst() {
    ensureObserver();
    for (const delay of BURST_DELAYS_MS) {
        const id = setTimeout(() => {
            burstTimers.delete(id);
            scanInlineMessages();
        }, delay);
        burstTimers.add(id);
    }
    startScanInterval();
}

export function startScanInterval(durationMs = LIMITS.scanDurationMs) {
    intervalStopAt = Math.max(intervalStopAt, Date.now() + durationMs);
    if (intervalId) return;
    intervalId = setInterval(() => {
        scanInlineMessages();
        if (Date.now() >= intervalStopAt) {
            clearInterval(intervalId);
            intervalId = null;
        }
    }, LIMITS.scanIntervalMs);
}

/** 注入（或按开关清除）让 AI 自动带 [image] 标签的系统提示词。 */
export function registerSystemPrompt() {
    const s = peekSettings();
    const instruction = String(readSectionPrompt(s, 'image') || '').trim();
    const active = s.enabled && s.autoInjectPrompt && instruction;
    const placement = { position: s.promptPosition, depth: s.promptDepth };
    for (const [section, suffix] of [['speech', 'voice'], ['video', 'video']]) {
        const media = readMediaSettings(s, section);
        const prompt = readSectionPrompt(s, section, media.provider);
        const text = section === 'speech' ? renderVoicePrompt(prompt, media.profiles[media.provider].presets) : prompt;
        setExtensionPrompt(`${EXT_ID}-${suffix}`, s.enabled && media.enabled && media.autoInject ? text.trim() : '', placement);
    }
    return setExtensionPrompt(EXT_ID, active ? instruction : '', placement);
}

/** 判断某条 MutationRecord 是否仅为本插件自身替换文本为内联控件引起的变更。 */
function isOwnRenderMutation(m) {
    if (m.type !== 'childList' || !m.addedNodes?.length) return false;
    let hasRenderedEl = false;
    for (const n of m.addedNodes) {
        if (n.nodeType === ELEMENT_NODE) {
            if (n.dataset?.stAiRendered === '1' || n.matches?.(RENDERED_SELECTOR)) {
                hasRenderedEl = true;
            } else {
                return false;
            }
        } else if (n.nodeType !== TEXT_NODE) {
            return false;
        }
    }
    if (!hasRenderedEl) return false;
    for (const n of m.removedNodes || []) {
        if (n.nodeType !== TEXT_NODE) return false;
    }
    return true;
}

/** 判断变更是否可能影响聊天消息正文（排除本插件自身面板与内联控件内部更新）。 */
function isRelevantMutation(m) {
    if (isOwnRenderMutation(m)) return false;
    const targetEl = m.target?.nodeType === ELEMENT_NODE ? m.target : m.target?.parentElement;
    if (targetEl?.closest?.(OWN_UI_SELECTOR)) return false;
    if (observedTarget && observedTarget === document.body) {
        if (targetEl?.closest?.('#chat, .mes, .mes_text')) return true;
        for (const n of m.addedNodes || []) {
            if (n.nodeType === ELEMENT_NODE && (n.matches?.('#chat, .mes, .mes_text') || n.querySelector?.('#chat, .mes, .mes_text'))) {
                return true;
            }
        }
        return false;
    }
    return true;
}

function handleMutations(mutations) {
    if (!mutations.some(isRelevantMutation)) return;
    scheduleScan(LIMITS.scanDebounceMs);
    scheduleRecheck(RECHECK_DELAY_MS);
}

/** 确保 MutationObserver 挂在当前存活的 #chat（或兜底 document.body）上。 */
function ensureObserver() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return false;
    const target = document.getElementById('chat') || document.body;
    if (!target) return false;
    if (observer && observedTarget === target && observedTarget.isConnected) return true;
    observer?.disconnect();
    observer = new MutationObserver(handleMutations);
    observer.observe(target, { childList: true, subtree: true, characterData: true });
    observedTarget = target;
    return true;
}

export function stopScanner() {
    if (intervalId) { clearInterval(intervalId); intervalId = null; }
    intervalStopAt = 0;
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    if (recheckTimer) { clearTimeout(recheckTimer); recheckTimer = null; }
    for (const id of burstTimers) clearTimeout(id);
    burstTimers.clear();
    observer?.disconnect();
    observer = null;
    observedTarget = null;
}

/** 挂 MutationObserver + ST 事件；重复调用会先清理旧的，避免多次加载时泄漏。 */
export function initScanner() {
    stopScanner();
    registerSystemPrompt();

    if (!ensureObserver()) {
        log.warn('找不到聊天容器，扫描器未启动');
        return false;
    }
    scanBurst();

    if (!eventsBound) {
        eventsBound = true;
        window.addEventListener('focus', scanBurst);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) scanBurst(); });
        onStEvents([
            'CHAT_CHANGED', 'MESSAGE_RECEIVED', 'MESSAGE_SENT', 'MESSAGE_EDITED', 'MESSAGE_UPDATED',
            'MESSAGE_SWIPED', 'GENERATION_ENDED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED',
        ], scanBurst);
        // ST 内部可能清空扩展提示词，每次生成前重新注入
        onStEvents(['GENERATION_STARTED'], registerSystemPrompt);
    }
    log.info('内联扫描器已启动');
    return true;
}
