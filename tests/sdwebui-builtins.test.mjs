import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SYSTEM_PROMPT } from '../src/core/default-prompt.js';
import { SDWEBUI_DEFAULT_PARAMS, switchImageProvider } from '../src/core/image-profiles.js';
import {
    SDWEBUI_BUILTIN_DEFAULT_PRESET, SDWEBUI_BUILTIN_PRESETS, mergeBuiltinSdWebuiPresets, readPromptPresets,
} from '../src/core/library.js';
import { applyBuiltinDefaults } from '../src/settings.js';
import { buildSelfHostedPlan } from '../src/media/selfhosted.js';

const EXPECTED_NEGATIVE = 'low quality, worst quality, normal quality, text, signature, jpeg artifacts, bad anatomy, bad hands, extra fingers, missing fingers, old, early, copyright name, watermark, artist name, futa with female, futanari, skinny, ribs, glowing eyes, neon eyes, overexposed, bright background, white background, flat color, cel shading, thick outlines';
const EXPECTED_COMMON_SUFFIX = 'chiaroscuro, dramatic rim light, painterly, delicate brushwork, depth of field';
const EXPECTED_LIGHT_SUFFIX = 'dramatic rim light, painterly, delicate brushwork, depth of field';

test('SD WebUI 内置 5 套画师串预设名称、前后置正面与负面完全匹配规范', () => {
    const names = Object.keys(SDWEBUI_BUILTIN_PRESETS);
    assert.deepEqual(names, [
        '灵动暗夜厚涂',
        '清冷油画仙气',
        '软萌通透肉感',
        '轻快日系漫感',
        '锐利高对比御姐',
    ]);
    assert.equal(SDWEBUI_BUILTIN_DEFAULT_PRESET, '灵动暗夜厚涂');

    assert.equal(
        SDWEBUI_BUILTIN_PRESETS.灵动暗夜厚涂.prefix,
        String.raw`masterpiece, best quality, very aesthetic, absurdres, (ask \(askzy\):0.95), (sho \(sho lmaru\):0.75), (rei \(sanbonzakura\):0.45)`,
    );
    assert.equal(
        SDWEBUI_BUILTIN_PRESETS.清冷油画仙气.prefix,
        String.raw`masterpiece, best quality, very aesthetic, absurdres, (ask \(askzy\):1.2), (rei \(sanbonzakura\):0.6), (reoen:0.5)`,
    );
    assert.equal(
        SDWEBUI_BUILTIN_PRESETS.软萌通透肉感.prefix,
        String.raw`masterpiece, best quality, very aesthetic, absurdres, (ningen mame:0.9), (sho \(sho lmaru\):0.8), (ke-ta:0.55)`,
    );
    assert.equal(
        SDWEBUI_BUILTIN_PRESETS.轻快日系漫感.prefix,
        String.raw`masterpiece, best quality, very aesthetic, absurdres, (anmi:0.85), (shiratama \(shiratamaco\):0.75), (fuzichoco:0.5)`,
    );
    assert.equal(
        SDWEBUI_BUILTIN_PRESETS.锐利高对比御姐.prefix,
        String.raw`masterpiece, best quality, very aesthetic, absurdres, (miv4t:0.9), (dino \(dinoartforame\):0.75), (ask \(askzy\):0.5)`,
    );

    for (const name of names) {
        assert.equal(SDWEBUI_BUILTIN_PRESETS[name].negative, EXPECTED_NEGATIVE, name);
        assert.equal(
            SDWEBUI_BUILTIN_PRESETS[name].suffix,
            name === '轻快日系漫感' ? EXPECTED_LIGHT_SUFFIX : EXPECTED_COMMON_SUFFIX,
            name,
        );
    }
});

test('SD WebUI 默认额外参数 JSON 合法且在切换接口与请求计划中生效', () => {
    const parsed = JSON.parse(SDWEBUI_DEFAULT_PARAMS);
    assert.deepEqual(parsed, {
        steps: 22,
        cfg_scale: 4.5,
        sampler_name: 'Euler a',
        width: 832,
        height: 1216,
    });

    const switched = switchImageProvider({ imageProvider: 'auto', apiBase: 'https://x.test/v1', size: '1024x1024' }, 'sdwebui');
    assert.equal(switched.imageParams, SDWEBUI_DEFAULT_PARAMS);

    const plan = buildSelfHostedPlan('image', {
        provider: 'sdwebui',
        base: 'http://127.0.0.1:7860',
        size: '832x1216',
        extra: switched.imageParams,
    }, '1girl, solo', { random: () => 42 });
    assert.deepEqual(
        [plan.body.steps, plan.body.cfg_scale, plan.body.sampler_name, plan.body.width, plan.body.height],
        [22, 4.5, 'Euler a', 832, 1216],
    );
});

test('默认 AI 自动出图提示词已更新为 SDXL / Illustrious 英文 Danbooru 规范', () => {
    assert.ok(DEFAULT_SYSTEM_PROMPT.startsWith('### 随文生图标签规范（SDXL / Illustrious 专用）'));
    assert.match(DEFAULT_SYSTEM_PROMPT, /\*\*格式铁律：\*\*/);
    assert.match(DEFAULT_SYSTEM_PROMPT, /\*\*画面拼装顺序：\*\*/);
    assert.match(DEFAULT_SYSTEM_PROMPT, /\*\*出片质感要求：\*\*/);
    assert.match(DEFAULT_SYSTEM_PROMPT, /\[image\]1girl, solo, pov, three-quarter shot, knees up,[\s\S]+drifting pink petals\[\/image\]$/);
});

test('兼容已有本地配置：保留地址/模型/令牌与自定义参数，仅补全缺失画师串和空额外参数', () => {
    const saved = {
        imageProvider: 'sdwebui',
        apiBase: 'http://127.0.0.1:9999',
        model: 'my-illustrious-v2.safetensors',
        sdAuth: 'nm_my_local_bearer_token',
        selfHostedViaSt: false,
        imageParams: '',
        promptPresetProfiles: {
            sdwebui: {
                items: {
                    默认: { prefix: '', suffix: '', negative: '' },
                    我的自定义: { prefix: 'custom_artist', suffix: '', negative: 'bad' },
                },
                active: '默认',
                random: false,
            },
        },
    };

    const merged = applyBuiltinDefaults(saved);
    // 保留用户已填写的连接信息
    assert.equal(merged.apiBase, 'http://127.0.0.1:9999');
    assert.equal(merged.model, 'my-illustrious-v2.safetensors');
    assert.equal(merged.sdAuth, 'nm_my_local_bearer_token');
    assert.equal(merged.selfHostedViaSt, false);
    // 空的 SD WebUI 额外参数自动补全
    assert.equal(merged.imageParams, SDWEBUI_DEFAULT_PARAMS);

    // 保留原有条目 + 补全 5 套内置预设，且因「默认」为空自动切换到「灵动暗夜厚涂」
    const sdLib = readPromptPresets(merged, 'sdwebui');
    assert.equal(sdLib.active, '灵动暗夜厚涂');
    assert.equal(sdLib.items.我的自定义.prefix, 'custom_artist');
    for (const name of Object.keys(SDWEBUI_BUILTIN_PRESETS)) {
        assert.ok(Object.hasOwn(sdLib.items, name), name);
    }

    // 不污染 NovelAI / ComfyUI 画师串
    assert.deepEqual(Object.keys(readPromptPresets(merged, 'novelai').items), ['默认']);
    assert.deepEqual(Object.keys(readPromptPresets(merged, 'comfyui').items), ['默认']);

    // 已定制的同名预设、非空「默认」画师串、非空额外参数均不被覆盖
    const customized = applyBuiltinDefaults({
        imageProvider: 'sdwebui',
        imageParams: '{"steps": 30}',
        promptPresetProfiles: {
            sdwebui: {
                items: {
                    默认: { prefix: 'my_default_tag', suffix: '', negative: '' },
                    灵动暗夜厚涂: { prefix: 'user_modified_prefix', suffix: 'custom_suffix', negative: 'custom_neg' },
                },
                active: '默认',
                random: true,
            },
        },
    });
    assert.equal(customized.imageParams, '{"steps": 30}');
    const customLib = readPromptPresets(customized, 'sdwebui');
    assert.equal(customLib.active, '默认');
    assert.equal(customLib.random, true);
    assert.equal(customLib.items.灵动暗夜厚涂.prefix, 'user_modified_prefix');
    assert.ok(Object.hasOwn(customLib.items, '清冷油画仙气'));

    // 未处于 sdwebui 页但 imageProfiles.sdwebui 额外参数为空时也能自动补全
    const otherActive = applyBuiltinDefaults({
        imageProvider: 'openai',
        imageParams: '',
        imageProfiles: {
            sdwebui: { apiBase: 'http://127.0.0.1:7860', model: 'm1', imageParams: '', size: '832x1216' },
        },
    });
    assert.equal(otherActive.imageParams, '');
    assert.equal(otherActive.imageProfiles.sdwebui.imageParams, SDWEBUI_DEFAULT_PARAMS);
    assert.equal(otherActive.imageProfiles.sdwebui.model, 'm1');

    // mergeBuiltinSdWebuiPresets 幂等
    assert.equal(mergeBuiltinSdWebuiPresets(merged), merged);
});
