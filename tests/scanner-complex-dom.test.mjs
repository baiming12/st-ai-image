import test from 'node:test';
import assert from 'node:assert/strict';
import {
    initScanner, isInsideReasoningBlock, isReasoningElement, processMessageElement, stopScanner,
} from '../src/inline/scanner.js';
import { LIMITS } from '../src/core/constants.js';
import { saveSettings } from '../src/settings.js';
import { fetchModelList } from '../src/api/images.js';

/** 轻量 DOM 模拟：足以测试 TreeWalker、节点替换、dataset、closest/matches 与 MutationObserver。 */
function createFakeDom() {
    const NodeFilter = {
        SHOW_ELEMENT: 1,
        SHOW_TEXT: 4,
        FILTER_ACCEPT: 1,
        FILTER_REJECT: 2,
        FILTER_SKIP: 3,
    };

    const observers = new Set();
    function notifyObservers(record) {
        for (const obs of observers) {
            if (!obs.target) continue;
            if (record.target === obs.target || isDescendant(obs.target, record.target)) {
                obs.queue.push(record);
                obs.flushSoon();
            }
        }
    }
    function isDescendant(root, node) {
        let cur = node?.parentNode;
        while (cur) {
            if (cur === root) return true;
            cur = cur.parentNode;
        }
        return false;
    }

    function selectorMatches(el, selector) {
        if (!el || el.nodeType !== 1) return false;
        return selector.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
            const tokens = part.match(/(?:#[\w-]+|\.[\w-]+|\[[^\]]+\]|[\w-]+)/g) || [];
            if (!tokens.length) return false;
            return tokens.every((tok) => {
                if (tok.startsWith('#')) return el.id === tok.slice(1);
                if (tok.startsWith('.')) return el.classList.contains(tok.slice(1));
                if (tok.startsWith('[')) {
                    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(tok);
                    if (!m) return false;
                    const attr = m[1];
                    const val = el.getAttribute(attr);
                    return m[2] === undefined ? val !== null : val === m[2];
                }
                return el.tagName === tok.toUpperCase();
            });
        });
    }

    class FakeNode {
        constructor(nodeType) {
            this.nodeType = nodeType;
            this.parentNode = null;
            this.childNodes = [];
        }
        get parentElement() {
            return this.parentNode?.nodeType === 1 ? this.parentNode : null;
        }
        get isConnected() {
            let cur = this;
            while (cur.parentNode) cur = cur.parentNode;
            return cur === document.body || cur === document;
        }
        append(...items) {
            for (const item of items) {
                if (item == null) continue;
                const child = typeof item === 'string' ? document.createTextNode(item) : item;
                if (child.nodeType === 11) {
                    const moved = [...child.childNodes];
                    child.childNodes.length = 0;
                    for (const n of moved) this.append(n);
                    continue;
                }
                if (child.parentNode) {
                    const idx = child.parentNode.childNodes.indexOf(child);
                    if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
                }
                child.parentNode = this;
                this.childNodes.push(child);
                notifyObservers({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] });
            }
        }
        replaceChildren(...items) {
            const removed = [...this.childNodes];
            for (const c of removed) c.parentNode = null;
            this.childNodes.length = 0;
            if (removed.length) notifyObservers({ type: 'childList', target: this, addedNodes: [], removedNodes: removed });
            this.append(...items);
        }
        replaceChild(newChild, oldChild) {
            const idx = this.childNodes.indexOf(oldChild);
            if (idx < 0) return oldChild;
            const added = newChild.nodeType === 11 ? [...newChild.childNodes] : [newChild];
            if (newChild.nodeType === 11) newChild.childNodes.length = 0;
            for (const n of added) n.parentNode = this;
            oldChild.parentNode = null;
            this.childNodes.splice(idx, 1, ...added);
            notifyObservers({ type: 'childList', target: this, addedNodes: added, removedNodes: [oldChild] });
            return oldChild;
        }
        remove() {
            if (!this.parentNode) return;
            const p = this.parentNode;
            const idx = p.childNodes.indexOf(this);
            if (idx >= 0) {
                p.childNodes.splice(idx, 1);
                this.parentNode = null;
                notifyObservers({ type: 'childList', target: p, addedNodes: [], removedNodes: [this] });
            }
        }
    }

    class FakeText extends FakeNode {
        constructor(text) {
            super(3);
            this._value = String(text ?? '');
        }
        get nodeValue() { return this._value; }
        set nodeValue(v) { this._value = String(v ?? ''); }
        get textContent() { return this._value; }
        set textContent(v) { this._value = String(v ?? ''); }
    }

    class FakeFragment extends FakeNode {
        constructor() { super(11); }
    }

    class FakeElement extends FakeNode {
        constructor(tag) {
            super(1);
            this.tagName = String(tag).toUpperCase();
            this._attrs = new Map();
            this._classes = new Set();
            this.dataset = new Proxy({}, {
                get: (_t, key) => {
                    const attr = `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
                    return this._attrs.has(attr) ? this._attrs.get(attr) : undefined;
                },
                set: (_t, key, value) => {
                    const attr = `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
                    this._attrs.set(attr, String(value));
                    return true;
                },
                deleteProperty: (_t, key) => {
                    const attr = `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
                    this._attrs.delete(attr);
                    return true;
                },
            });
            this.classList = {
                add: (...names) => { for (const n of names) if (n) this._classes.add(n); },
                remove: (...names) => { for (const n of names) this._classes.delete(n); },
                contains: (n) => this._classes.has(n),
                toggle: (n, force) => {
                    const on = force === undefined ? !this._classes.has(n) : !!force;
                    if (on) this._classes.add(n); else this._classes.delete(n);
                    return on;
                },
            };
        }
        get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
        get id() { return this._attrs.get('id') || ''; }
        set id(v) { this._attrs.set('id', String(v)); }
        get className() { return [...this._classes].join(' '); }
        set className(v) {
            this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
        }
        getAttribute(name) {
            if (name === 'class') return this.className || null;
            return this._attrs.has(name) ? this._attrs.get(name) : null;
        }
        setAttribute(name, value) {
            if (name === 'class') this.className = value;
            else this._attrs.set(name, String(value));
        }
        hasAttribute(name) { return this._attrs.has(name); }
        matches(sel) { return selectorMatches(this, sel); }
        closest(sel) {
            let cur = this;
            while (cur) {
                if (cur.nodeType === 1 && cur.matches(sel)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        querySelectorAll(sel) {
            const out = [];
            const walk = (el) => {
                for (const c of el.children) {
                    if (c.matches(sel)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
        get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
        set textContent(v) {
            const text = String(v ?? '');
            this.replaceChildren(text ? document.createTextNode(text) : null);
        }
        addEventListener() {}
        compareDocumentPosition() { return 0; }
    }

    class FakeMutationObserver {
        constructor(callback) {
            this.callback = callback;
            this.target = null;
            this.queue = [];
            this.scheduled = false;
        }
        observe(target) {
            this.target = target;
            observers.add(this);
        }
        disconnect() {
            observers.delete(this);
            this.target = null;
            this.queue.length = 0;
        }
        takeRecords() { return this.queue.splice(0); }
        flushSoon() {
            if (this.scheduled) return;
            this.scheduled = true;
            queueMicrotask(() => {
                this.scheduled = false;
                if (!this.queue.length) return;
                const batch = this.queue.splice(0);
                this.callback(batch, this);
            });
        }
    }

    const body = new FakeElement('body');
    const document = {
        body,
        createElement: (tag) => new FakeElement(tag),
        createTextNode: (text) => new FakeText(text),
        createDocumentFragment: () => new FakeFragment(),
        getElementById: (id) => body.querySelector(`#${id}`),
        querySelector: (sel) => body.querySelector(sel),
        querySelectorAll: (sel) => body.querySelectorAll(sel),
        addEventListener() {},
        createTreeWalker(root, whatToShow, filter) {
            const collected = [];
            const accept = typeof filter === 'function' ? filter : filter?.acceptNode;
            const walk = (parent) => {
                for (const child of parent.childNodes) {
                    const showBit = child.nodeType === 1 ? NodeFilter.SHOW_ELEMENT : (child.nodeType === 3 ? NodeFilter.SHOW_TEXT : 0);
                    let decision = NodeFilter.FILTER_SKIP;
                    if (whatToShow & showBit) {
                        decision = accept ? accept(child) : NodeFilter.FILTER_ACCEPT;
                    }
                    if (decision === NodeFilter.FILTER_REJECT) continue;
                    if (decision === NodeFilter.FILTER_ACCEPT) collected.push(child);
                    if (child.nodeType === 1) walk(child);
                }
            };
            walk(root);
            let idx = -1;
            return {
                get currentNode() { return collected[idx] || root; },
                nextNode() {
                    idx++;
                    return idx < collected.length ? collected[idx] : null;
                },
            };
        },
    };

    return { document, Node: FakeNode, NodeFilter, MutationObserver: FakeMutationObserver, FakeElement };
}

function withFakeDom(fn) {
    return async (t) => {
        const dom = createFakeDom();
        const prev = {
            document: globalThis.document,
            window: globalThis.window,
            Node: globalThis.Node,
            NodeFilter: globalThis.NodeFilter,
            MutationObserver: globalThis.MutationObserver,
        };
        globalThis.document = dom.document;
        globalThis.window = { addEventListener() {} };
        globalThis.Node = dom.Node;
        globalThis.NodeFilter = dom.NodeFilter;
        globalThis.MutationObserver = dom.MutationObserver;
        t.after(() => {
            stopScanner();
            for (const [k, v] of Object.entries(prev)) {
                if (v === undefined) delete globalThis[k];
                else globalThis[k] = v;
            }
        });
        await fn(dom);
    };
}

test('复杂 TauriTavern 消息：自定义 XML 标签、状态栏、非思维链 <details> 正常渲染；<script>/<style>/<code>/<pre> 与真思维链跳过', withFakeDom(async ({ document }) => {
    const chat = document.createElement('div');
    chat.id = 'chat';
    document.body.append(chat);

    const mes = document.createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '7');
    const mesText = document.createElement('div');
    mesText.className = 'mes_text';
    mes.append(mesText);
    chat.append(mes);

    // 1. 应跳过的区块：script / style / code / pre / 真思维链
    const script = document.createElement('script');
    script.textContent = 'const demo = "[image]script should skip[/image]";';
    const style = document.createElement('style');
    style.textContent = '/* [image]style should skip[/image] */';
    const code = document.createElement('code');
    code.textContent = '[image]code should skip[/image]';
    const pre = document.createElement('pre');
    pre.textContent = '[image]pre should skip[/image]';

    const reasoningDetails = document.createElement('details');
    reasoningDetails.className = 'mes_reasoning_details';
    const reasoningSummary = document.createElement('summary');
    reasoningSummary.textContent = 'Thought for 4s';
    reasoningDetails.append(reasoningSummary, document.createTextNode('[image]reasoning details skip[/image]'));

    const cnThinkingDetails = document.createElement('details');
    const cnSummary = document.createElement('summary');
    cnSummary.textContent = '💭 思考过程';
    cnThinkingDetails.append(cnSummary, document.createTextNode('[image]cn thinking skip[/image]'));

    const thinkTag = document.createElement('think');
    thinkTag.textContent = '[image]think tag skip[/image]';

    // 2. 必须渲染的区块：状态栏折叠面板、自定义 XML 标签、跨节点拆分
    const statusDetails = document.createElement('details');
    statusDetails.className = 'status-panel';
    const statusSummary = document.createElement('summary');
    statusSummary.textContent = '📊 角色状态栏';
    const statusBody = document.createElement('div');
    statusBody.textContent = 'HP: 100 | 场景：[image]golden tavern hall[/image]';
    statusDetails.append(statusSummary, statusBody);

    const updateVar = document.createElement('updatevariable');
    updateVar.textContent = 'hp = 100';

    const storyTag = document.createElement('story');
    const sceneTag = document.createElement('scene');
    const p = document.createElement('p');
    const em = document.createElement('em');
    em.textContent = 'silver moonlight';
    p.append('窗外起风了。[image]girl by window, ', em, '[/image] 她回头望来。');
    sceneTag.append(p);
    storyTag.append(sceneTag);

    mesText.append(script, style, code, pre, reasoningDetails, cnThinkingDetails, thinkTag, statusDetails, updateVar, storyTag);

    assert.equal(isReasoningElement(reasoningDetails), true);
    assert.equal(isReasoningElement(cnThinkingDetails), true);
    assert.equal(isReasoningElement(thinkTag), true);
    assert.equal(isReasoningElement(statusDetails), false);
    assert.equal(isInsideReasoningBlock(statusBody), false);

    assert.equal(processMessageElement(mesText, { allowImageRequests: true }), true);

    const buttons = mesText.querySelectorAll('.st_gpt_inline_gen');
    assert.equal(buttons.length, 2);
    assert.deepEqual(buttons.map((b) => b.dataset.prompt), ['golden tavern hall', 'girl by window, silver moonlight']);
    assert.ok(buttons.every((b) => b.dataset.stAiRendered === '1'));

    // 跳过区保持原样，未插入按钮
    assert.equal(script.querySelectorAll('.st_gpt_inline_gen').length, 0);
    assert.equal(style.querySelectorAll('.st_gpt_inline_gen').length, 0);
    assert.equal(code.querySelectorAll('.st_gpt_inline_gen').length, 0);
    assert.equal(pre.querySelectorAll('.st_gpt_inline_gen').length, 0);
    assert.equal(reasoningDetails.querySelectorAll('.st_gpt_inline_gen').length, 0);
    assert.equal(cnThinkingDetails.querySelectorAll('.st_gpt_inline_gen').length, 0);
    assert.equal(thinkTag.querySelectorAll('.st_gpt_inline_gen').length, 0);

    // 幂等性：重复扫描不会重复渲染
    assert.equal(processMessageElement(mesText, { allowImageRequests: true }), false);
    assert.equal(mesText.querySelectorAll('.st_gpt_inline_gen').length, 2);

    // 状态栏脚本动态更新无关变量时，保留已有按钮不重复生成
    updateVar.textContent = 'hp = 92';
    assert.equal(processMessageElement(mesText, { allowImageRequests: true }), false);
    assert.equal(mesText.querySelectorAll('.st_gpt_inline_gen').length, 2);
}));

test('防抖 MutationObserver（300ms）能在状态栏/扩展二次重绘覆盖后自动恢复按钮且不重复渲染', withFakeDom(async ({ document }) => {
    assert.equal(LIMITS.scanDebounceMs, 300);
    await saveSettings({ enabled: true, autoDetect: true });

    const chat = document.createElement('div');
    chat.id = 'chat';
    document.body.append(chat);

    const mes = document.createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '1');
    const mesText = document.createElement('div');
    mesText.className = 'mes_text';
    mesText.textContent = '初版正文 [image]red lantern street[/image]';
    mes.append(mesText);
    chat.append(mes);

    initScanner();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(mesText.querySelectorAll('.st_gpt_inline_gen').length, 1);

    // 模拟 TauriTavern 状态栏/正则脚本延迟整段重绘 .mes_text，覆盖掉了已有按钮
    const story = document.createElement('story');
    story.textContent = '重绘后的正文 [image]red lantern street[/image]';
    mesText.replaceChildren(story);
    assert.equal(mesText.querySelectorAll('.st_gpt_inline_gen').length, 0);

    // 等待 300ms 防抖扫描触发
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(mesText.querySelectorAll('.st_gpt_inline_gen').length, 1);
    assert.equal(mesText.querySelector('.st_gpt_inline_gen').dataset.prompt, 'red lantern street');
    assert.equal(mesText.querySelector('.st_gpt_inline_gen').dataset.stAiRendered, '1');
}));

test('SD WebUI 直连拉取模型列表也兼容 Bearer 与 Basic 认证', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return Response.json([{ title: 'dreamshaper.safetensors', model_name: 'dreamshaper' }]);
    };

    await saveSettings({
        imageProvider: 'sdwebui',
        apiBase: 'http://127.0.0.1:7860',
        sdAuth: 'nightmare_token_xyz',
        selfHostedViaSt: false,
    });
    const list1 = await fetchModelList();
    assert.deepEqual(list1, [{ id: 'dreamshaper.safetensors', name: 'dreamshaper' }]);
    assert.equal(calls[0].url, 'http://127.0.0.1:7860/sdapi/v1/sd-models');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer nightmare_token_xyz');

    await saveSettings({
        imageProvider: 'sdwebui',
        apiBase: 'http://127.0.0.1:7860',
        sdAuth: 'admin:secret',
        selfHostedViaSt: false,
    });
    await fetchModelList();
    assert.equal(calls[1].init.headers.Authorization, `Basic ${Buffer.from('admin:secret').toString('base64')}`);
});
