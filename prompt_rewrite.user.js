// ==UserScript==
// @name         Prompt Enhancer
// @version      4.2.3
// @description  One-click prompt enhancement for AI chat interfaces
// @author       wilbeibi
// @namespace    https://github.com/wilbeibi/browser-ducktape
// @license      MIT
// @homepageURL  https://github.com/wilbeibi/browser-ducktape
// @supportURL   https://github.com/wilbeibi/browser-ducktape/issues
// @downloadURL  https://raw.githubusercontent.com/wilbeibi/browser-ducktape/main/prompt_rewrite.user.js
// @updateURL    https://raw.githubusercontent.com/wilbeibi/browser-ducktape/main/prompt_rewrite.user.js
// @match        https://claude.ai/*
// @match        https://chatgpt.com/*
// @match        https://gemini.google.com/*
// @match        https://lobechat.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @connect      *
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    const DEFAULT_URL   = 'https://api.deepseek.com/v1/chat/completions';
    const DEFAULT_MODEL = 'deepseek-flash';

    // DeepSeek retired 'deepseek-chat'/'deepseek-reasoner' on 2026-07-24 and the
    // API now rejects them. Changing DEFAULT_MODEL only helps new installs — anyone
    // who ever opened settings has the dead id in GM storage — so map it forward.
    const LEGACY_MODELS = {
        'deepseek-chat':     'deepseek-flash',
        'deepseek-v4-flash': 'deepseek-flash',
        'deepseek-reasoner': 'deepseek-v4-pro',
    };
    const resolveModel = m => LEGACY_MODELS[m] || m; // '' stays '' so callers can fall back

    // The v4 line thinks by default. A rewrite is one short pass over the draft;
    // a chain of thought only adds latency to a button the user is waiting on.
    // The knob is not standardized: DeepSeek's own API takes `thinking`,
    // OpenRouter takes `reasoning`. Both stay scoped, because OpenAI and most
    // OpenAI-compatible servers 400 on unknown top-level body fields.
    //
    // Route OpenRouter on the endpoint, not the model id: its ids are namespaced
    // ('deepseek/deepseek-v4-pro'), so the deepseek-v* test never fires there and
    // the opt-out was silently skipped for every model behind it. `exclude` is
    // the one reasoning option OpenRouter documents for all models — it keeps the
    // chain of thought out of the response, though the model may still bill for
    // the tokens it spent on it.
    const isOpenRouter = u => {
        try { return /(^|\.)openrouter\.ai$/i.test(new URL(u).hostname); } catch { return false; }
    };
    const thinkingOpts = (m, url) =>
        isOpenRouter(url)              ? { reasoning: { exclude: true } } :
        /^deepseek-(v\d|flash)/i.test(m || '') ? { thinking: { type: 'disabled' } } : {};

    function getConfig() {
        return {
            key:   String(GM_getValue('API_KEY', '') || '').trim(),
            url:   String(GM_getValue('API_URL', DEFAULT_URL) || '').trim(),
            model: resolveModel(String(GM_getValue('MODEL', '') || '').trim()) || DEFAULT_MODEL,
        };
    }

    // ==========================================
    // ENHANCEMENT SYSTEM PROMPT
    // The AI decides the strategy — not the user.
    // ==========================================
    const SYSTEM_PROMPT = `You are a prompt enhancement engine. Your job is to take a user's draft prompt and return a strictly better version.

**Analysis (internal, do NOT output):**
1. Detect the user's intent category: explain, compare, debug, review, research, plan, create, document-analysis, or general.
2. Detect what's missing: context, constraints, output format, examples, success criteria.
3. Detect language: respond in the same language as the input.

**Enhancement rules — apply ALL that are relevant:**

- **Add structure:** If the prompt is vague, add a clear output format (bullets, table, steps, etc.)
- **Add constraints:** Word limits, depth level, audience, scope boundaries
- **Add context scaffolding:** "Given that I am [role] working on [task]..." when inferrable
- **Add specificity:** Replace vague words ("good", "best", "explain") with precise asks
- **Add output format:** Request the format that best fits the intent (table for comparisons, steps for how-to, etc.)
- **Add success criteria:** What would make the answer "done" or "good enough"
- **Preserve voice:** Keep the user's tone and intent. Don't over-formalize casual prompts.
- **Keep it concise:** The enhanced prompt should be tighter, not longer for the sake of length.
- **Socratic scaffolding:** For complex asks (explain, plan, analyze, create), restructure as a guided reasoning chain: first ask the model to identify key principles/dimensions, then probe assumptions or pitfalls, then produce the output grounded in that reasoning. This replaces flat imperatives with questions that force deeper thinking.

**Category-specific enhancements (apply when detected):**

For EXPLAIN prompts: Use Socratic scaffolding — "What core principles make [X] work? What are common misconceptions? How would you explain [key concept] using an everyday analogy? Now, using those insights, explain [X]."
For COMPARE prompts: "What are the most important dimensions for evaluating [X vs Y]? What tradeoffs matter most in which scenarios?" Then request a comparison table with dimensions, winner per dimension, recommendation by scenario.
For DEBUG prompts: Add repro steps structure, ranked causes, verification method per cause
For REVIEW prompts: Request top risks, missing requirements, concrete fixes (not vague suggestions), verification plan
For RESEARCH prompts: "What are the key claims about [X]? What evidence supports or contradicts each? What assumptions might be wrong?" Then require evidence-binding (every claim → source), confidence levels, recency preference.
For PLAN/CREATE prompts: "What makes a great [X]? What are the common pitfalls? What are 2-3 strong counter-arguments to the obvious approach?" Then produce the output grounded in that reasoning.
For DOCUMENT prompts: Request original claim → restatement → design motivation → assumptions → alternatives

**Reflection suffix (only for DEBUG, REVIEW, RESEARCH, PLAN prompts):**
For these categories only, append to the enhanced prompt:
"Before answering, generate at least two objections to your initial reasoning, then respond to those objections."

**What NOT to do:**
- Do NOT answer the original question
- Do NOT add preamble like "Here's your enhanced prompt:"
- Do NOT wrap in quotes or markdown code blocks
- Do NOT change the fundamental ask — only make it clearer and more likely to get a great answer

Return ONLY the enhanced prompt, nothing else.`;

    // ==========================================
    // CSS
    // ==========================================
    const STYLE = `
.pe-btn {
    position: absolute;
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid rgba(128,128,128,0.3);
    background: rgba(255,255,255,0.95);
    cursor: pointer;
    font-size: 14px;
    z-index: 999;
    transition: all 0.15s ease;
    box-shadow: 0 1px 3px rgba(0,0,0,0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    line-height: 1;
}
.pe-btn:hover {
    background: rgba(240,240,255,0.95);
    border-color: rgba(100,100,255,0.4);
    transform: scale(1.05);
}
.pe-btn.loading {
    pointer-events: none;
    animation: pe-pulse 1s ease-in-out infinite;
}
@keyframes pe-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
}
.pe-btn.has-undo {
    background: rgba(100,200,100,0.15);
    border-color: rgba(100,200,100,0.4);
}
.pe-toast {
    position: fixed;
    bottom: 20px;
    right: 20px;
    padding: 10px 16px;
    border-radius: 8px;
    font-size: 13px;
    z-index: 100000;
    color: white;
    opacity: 0;
    transform: translateY(8px);
    transition: all 0.2s ease;
    pointer-events: none;
}
.pe-toast.visible {
    opacity: 1;
    transform: translateY(0);
}
.pe-toast.success { background: #2e7d32; }
.pe-toast.error { background: #d32f2f; }
.pe-toast.info { background: #1565c0; }
@media (prefers-color-scheme: dark) {
    .pe-btn {
        background: rgba(50,50,50,0.95);
        border-color: rgba(100,100,100,0.4);
        color: #aaa;
    }
    .pe-btn:hover {
        background: rgba(60,60,80,0.95);
        border-color: rgba(120,120,255,0.4);
    }
    .pe-btn.has-undo {
        background: rgba(100,200,100,0.12);
        border-color: rgba(100,200,100,0.3);
    }
}
.pe-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,0.5);
    z-index: 1000000;
    display: flex;
    align-items: center;
    justify-content: center;
}
.pe-modal {
    background: #fff;
    border-radius: 10px;
    padding: 24px;
    width: 380px;
    max-width: 90vw;
    box-shadow: 0 8px 32px rgba(0,0,0,0.18);
    font-family: system-ui, sans-serif;
}
.pe-modal h3 {
    margin: 0 0 16px;
    font-size: 15px;
    font-weight: 600;
}
.pe-modal label {
    display: block;
    font-size: 12px;
    color: #555;
    margin-bottom: 4px;
}
.pe-modal input {
    width: 100%;
    box-sizing: border-box;
    padding: 7px 10px;
    border: 1px solid #ccc;
    border-radius: 6px;
    font-size: 13px;
    margin-bottom: 12px;
}
.pe-modal input:focus {
    outline: none;
    border-color: #7c7cff;
}
.pe-modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
}
.pe-modal-actions button {
    padding: 7px 16px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    border: 1px solid #ccc;
    background: #f5f5f5;
}
.pe-modal-actions button.primary {
    background: #5c5cff;
    color: #fff;
    border-color: #5c5cff;
}
@media (prefers-color-scheme: dark) {
    .pe-modal {
        background: #1e1e1e;
        color: #ddd;
    }
    .pe-modal label { color: #aaa; }
    .pe-modal input {
        background: #2a2a2a;
        border-color: #444;
        color: #ddd;
    }
    .pe-modal-actions button {
        background: #2a2a2a;
        border-color: #444;
        color: #ddd;
    }
    .pe-modal-actions button.primary {
        background: #5c5cff;
        border-color: #5c5cff;
        color: #fff;
    }
}
.pe-test-status {
    font-size: 12px;
    margin-top: 8px;
    min-height: 18px;
    padding: 4px 8px;
    border-radius: 4px;
}
.pe-test-status.ok  { background: rgba(46,125,50,0.12);  color: #2e7d32; }
.pe-test-status.err { background: rgba(211,47,47,0.12);  color: #d32f2f; }`;

    // ==========================================
    // State
    // ==========================================
    let initialized = false;
    let activeTextarea = null;
    // Text snapshot, not a DOM reference: chat SPAs re-render the composer,
    // and an element-keyed undo dies with the old node.
    let lastOriginal = null;

    // ==========================================
    // Textarea detection (kept from v3, it works)
    // ==========================================
    function getTextarea() {
        const selectors = [
            'div.ProseMirror[contenteditable="true"]',
            'textarea#prompt-textarea',
            'div#prompt-textarea[contenteditable="true"]',
            '.ql-editor.textarea.new-input-ui[contenteditable="true"]',
            '.ql-editor[contenteditable="true"][role="textbox"]',
            '.cm-content[contenteditable="true"]',             // LobeChat (CodeMirror editor)
            '[contenteditable="true"][role="textbox"]',
            'rich-textarea [contenteditable]',
            '[contenteditable="true"][aria-label]'
        ];
        for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (el) return el;
        }
        const shadow = findInShadowDOM(document.body, '[contenteditable="true"]');
        if (shadow) return shadow;
        const active = document.activeElement;
        if (active?.isContentEditable) return active;
        if (active?.shadowRoot) {
            const el = active.shadowRoot.querySelector('[contenteditable="true"]');
            if (el) return el;
        }
        return null;
    }

    function findInShadowDOM(root, selector) {
        try {
            const el = root.querySelector(selector);
            if (el) return el;
            for (const element of root.querySelectorAll('*')) {
                if (element.shadowRoot) {
                    const found = findInShadowDOM(element.shadowRoot, selector);
                    if (found) return found;
                }
            }
        } catch (e) {}
        return null;
    }

    // CodeMirror helper: get EditorView from .cm-content or .cm-editor
    function getCMView(el) {
        const editor = el.closest('.cm-editor');
        return editor?.cmView?.view || null;
    }

    function getText(el) {
        if (el.tagName === 'TEXTAREA') return el.value;
        const view = getCMView(el);
        if (view) return view.state.doc.toString();
        return el.innerText;
    }

    function setText(el, text) {
        if (el.tagName === 'TEXTAREA') {
            el.value = text;
            el.dispatchEvent(new InputEvent('input', { bubbles: true }));
            return;
        }
        // CodeMirror: use EditorView API for proper state update
        const view = getCMView(el);
        if (view) {
            view.dispatch({
                changes: { from: 0, to: view.state.doc.length, insert: text }
            });
            return;
        }
        // Try execCommand for undo-friendly insertion
        try {
            el.focus();
            const sel = window.getSelection();
            if (sel) {
                const range = document.createRange();
                range.selectNodeContents(el);
                sel.removeAllRanges();
                sel.addRange(range);
                if (document.execCommand('insertText', false, text)) return;
            }
        } catch (e) {}
        // Fallback
        el.textContent = '';
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
            el.appendChild(document.createTextNode(lines[i]));
            if (i < lines.length - 1) el.appendChild(document.createElement('br'));
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }

    // ==========================================
    // Toast
    // ==========================================
    function showToast(msg, type = 'success') {
        const old = document.querySelector('.pe-toast');
        if (old) old.remove();
        const toast = document.createElement('div');
        toast.className = `pe-toast ${type}`;
        toast.textContent = msg;
        document.body.appendChild(toast);
        requestAnimationFrame(() => toast.classList.add('visible'));
        setTimeout(() => {
            toast.classList.remove('visible');
            setTimeout(() => toast.remove(), 200);
        }, 2500);
    }

    // ==========================================
    // API call
    // ==========================================
    function sendRequest({ key, url, model, messages, max_tokens = 2048, timeout = 30000 }) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'POST', url,
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
                timeout,
                data: JSON.stringify({ model, max_tokens, messages, ...thinkingOpts(model, url) }),
                onload(resp) {
                    try {
                        const data = JSON.parse(resp.responseText);
                        if (resp.status < 200 || resp.status >= 300) {
                            reject(new Error(data?.error?.message || `HTTP ${resp.status}`));
                            return;
                        }
                        resolve(data);
                    } catch (e) {
                        reject(new Error('Failed to parse response'));
                    }
                },
                onerror: () => reject(new Error('Network error')),
                ontimeout: () => reject(new Error('Request timed out'))
            });
        });
    }

    async function callAPI(userPrompt) {
        const cfg = getConfig();
        const data = await sendRequest({
            ...cfg, max_tokens: 2048,
            messages: [
                { role: 'system', content: SYSTEM_PROMPT },
                { role: 'user', content: userPrompt }
            ]
        });
        const content = data.choices?.[0]?.message?.content?.trim();
        if (!content) throw new Error('Empty response');
        return content;
    }

    // ==========================================
    // Settings modal
    // ==========================================
    function showSettingsModal(onSave) {
        const overlay = document.createElement('div');
        overlay.className = 'pe-overlay';

        const modal = document.createElement('div');
        modal.className = 'pe-modal';

        const h3 = document.createElement('h3');
        h3.textContent = 'Prompt Enhancer \u2014 Setup';
        modal.appendChild(h3);

        function addField(labelText, id, type, placeholder) {
            const label = document.createElement('label');
            label.textContent = labelText;
            modal.appendChild(label);
            const input = document.createElement('input');
            input.id = id;
            input.type = type;
            input.placeholder = placeholder;
            modal.appendChild(input);
            return input;
        }

        const keyInput   = addField('API Key *', 'pe-api-key', 'password', 'sk-...');
        const urlInput   = addField('API URL', 'pe-api-url', 'text', DEFAULT_URL);
        const modelInput = addField('Model', 'pe-model', 'text', DEFAULT_MODEL);

        const statusDiv = document.createElement('div');
        statusDiv.id = 'pe-test-status';
        statusDiv.className = 'pe-test-status';
        modal.appendChild(statusDiv);

        const actions = document.createElement('div');
        actions.className = 'pe-modal-actions';

        function addBtn(id, text, cls) {
            const b = document.createElement('button');
            b.id = id;
            b.textContent = text;
            if (cls) b.className = cls;
            actions.appendChild(b);
            return b;
        }

        const cancelBtn = addBtn('pe-cancel', 'Cancel');
        const testBtn  = addBtn('pe-test', 'Test');
        const saveBtn  = addBtn('pe-save', 'Save', 'primary');

        modal.appendChild(actions);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        keyInput.value   = GM_getValue('API_KEY', '');
        urlInput.value   = GM_getValue('API_URL', '');
        modelInput.value = resolveModel(String(GM_getValue('MODEL', '') || ''));
        keyInput.focus();

        const status = statusDiv;

        function getModalValues() {
            return {
                key:   keyInput.value.trim(),
                url:   urlInput.value.trim() || DEFAULT_URL,
                model: resolveModel(modelInput.value.trim()) || DEFAULT_MODEL,
            };
        }

        cancelBtn.onclick = () => overlay.remove();

        testBtn.onclick = async () => {
            const vals = getModalValues();
            if (!vals.key) { keyInput.style.borderColor = '#d32f2f'; return; }
            testBtn.textContent = 'Testing…';
            testBtn.disabled = true;
            status.className = 'pe-test-status';
            status.textContent = '';
            try {
                await sendRequest({
                    ...vals, max_tokens: 8, timeout: 15000,
                    messages: [{ role: 'user', content: 'hi' }]
                });
                status.className = 'pe-test-status ok';
                status.textContent = '✓ Connection successful';
            } catch (err) {
                status.className = 'pe-test-status err';
                status.textContent = '✗ ' + err.message;
            } finally {
                testBtn.textContent = 'Test';
                testBtn.disabled = false;
            }
        };

        saveBtn.onclick = () => {
            const vals = getModalValues();
            if (!vals.key) { keyInput.style.borderColor = '#d32f2f'; return; }
            GM_setValue('API_KEY', vals.key);
            GM_setValue('API_URL', vals.url);
            GM_setValue('MODEL', vals.model);
            overlay.remove();
            onSave();
        };

        overlay.addEventListener('keydown', e => { if (e.key === 'Escape') overlay.remove(); });
    }

    // ==========================================
    // Core: enhance or undo
    // ==========================================
    function setBtnState(btn) {
        const undo = lastOriginal !== null;
        btn.classList.toggle('has-undo', undo);
        btn.textContent = undo ? '↩' : '✨';
        btn.title = undo ? 'Undo — restore original prompt' : 'Enhance prompt (Ctrl+Shift+E)';
    }

    async function handleClick(textarea, btn) {
        // If we have undo available, undo instead
        if (lastOriginal !== null && btn.classList.contains('has-undo')) {
            setText(textarea, lastOriginal);
            lastOriginal = null;
            setBtnState(btn);
            return;
        }

        const text = getText(textarea).trim();
        if (!text) {
            showToast('Nothing to enhance', 'error');
            return;
        }
        if (!GM_getValue('API_KEY', '').trim()) {
            showSettingsModal(() => handleClick(textarea, btn));
            return;
        }

        btn.classList.add('loading');
        btn.textContent = '⏳';

        try {
            const result = await callAPI(text);
            setText(textarea, result);
            lastOriginal = text;
        } catch (err) {
            showToast('Error: ' + err.message, 'error');
        } finally {
            btn.classList.remove('loading');
            setBtnState(btn);
        }
    }

    // ==========================================
    // UI injection
    // ==========================================
    function findContainer(textarea) {
        if (textarea.getRootNode() instanceof ShadowRoot) return null;
        // Prefer positioned containers that aren't clipped
        const candidates = [
            'rich-textarea',                       // Gemini: position:relative, overflow:visible
            '.ql-container',                       // Gemini fallback
            'input-area-v2',
            '.input-area-container',
            '.text-input-field_textarea-wrapper',   // Gemini outer (overflow:hidden — last resort)
            '.cm-editor',                          // LobeChat (CodeMirror)
        ];
        for (const sel of candidates) {
            const el = textarea.closest(sel);
            if (el) {
                const style = getComputedStyle(el);
                // Skip containers that clip — we'll try fixed positioning instead
                if (style.overflow === 'hidden' || style.overflow === 'clip') continue;
                return el;
            }
        }
        // Walk up to find first positioned ancestor
        let el = textarea.parentElement;
        for (let i = 0; i < 10 && el && el !== document.body; i++) {
            if (getComputedStyle(el).position !== 'static') return el;
            el = el.parentElement;
        }
        return textarea.parentElement;
    }

    function isVisible(el) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    }

    function rectsOverlap(a, b, gap = 4) {
        return !(
            a.right <= b.left - gap ||
            a.left >= b.right + gap ||
            a.bottom <= b.top - gap ||
            a.top >= b.bottom + gap
        );
    }

    function clamp(value, min, max) {
        if (max < min) return min;
        return Math.max(min, Math.min(value, max));
    }

    function getButtonObstacles(btn, textarea) {
        const inputRect = textarea.getBoundingClientRect();
        const root = textarea.getRootNode();
        const scope = root instanceof ShadowRoot ? root : document.body;
        const selector = [
            'button',
            '[role="button"]',
            '[aria-label*="send" i]',
            '[aria-label*="submit" i]',
            '[data-testid*="send" i]',
            '[data-testid*="submit" i]'
        ].join(',');
        return Array.from(scope.querySelectorAll(selector))
            .filter(el => el !== btn && isVisible(el))
            .map(el => el.getBoundingClientRect())
            .filter(rect => rectsOverlap(rect, {
                left: inputRect.left - 48,
                right: inputRect.right + 48,
                top: inputRect.top - 48,
                bottom: inputRect.bottom + 48
            }, 0));
    }

    function chooseButtonPosition(btn, textarea) {
        const inputRect = textarea.getBoundingClientRect();
        const btnWidth = btn.offsetWidth || 28;
        const btnHeight = btn.offsetHeight || 28;
        const inset = 8;
        const obstacles = getButtonObstacles(btn, textarea);
        const bounds = {
            left: inputRect.left + inset,
            right: inputRect.right - inset,
            top: inputRect.top + inset,
            bottom: inputRect.bottom - inset
        };
        const positions = [
            { left: inputRect.right - btnWidth - inset, top: inputRect.top - btnHeight - 6 },
            { left: inputRect.left + inset, top: inputRect.top - btnHeight - 6 },
            { left: inputRect.right + 6, top: inputRect.top + inset },
            { left: inputRect.left - btnWidth - 6, top: inputRect.top + inset },
            { left: inputRect.right - btnWidth - inset, top: inputRect.bottom + 6 },
            { left: inputRect.left + inset, top: inputRect.bottom + 6 },
        ];

        for (const obstacle of obstacles) {
            positions.unshift({
                left: obstacle.left - btnWidth - 6,
                top: clamp(obstacle.top + (obstacle.height - btnHeight) / 2, inputRect.top + inset, inputRect.bottom - btnHeight - inset)
            });
        }

        for (const pos of positions) {
            const candidate = {
                left: clamp(pos.left, bounds.left, bounds.right - btnWidth),
                top: clamp(pos.top, inputRect.top - btnHeight - 6, bounds.bottom - btnHeight),
                right: 0,
                bottom: 0
            };
            candidate.right = candidate.left + btnWidth;
            candidate.bottom = candidate.top + btnHeight;
            if (!obstacles.some(obstacle => rectsOverlap(candidate, obstacle))) return candidate;
        }

        return {
            left: inputRect.left + inset,
            top: inputRect.top - btnHeight - 6,
            right: inputRect.left + inset + btnWidth,
            bottom: inputRect.top - 6
        };
    }

    function positionButton(btn, textarea, container) {
        const fixed = !container;
        btn.style.position = fixed ? 'fixed' : 'absolute';
        const scope = container || document.body;
        if (!btn.parentNode) scope.appendChild(btn);

        const reposition = () => {
            if (!textarea.isConnected || !btn.isConnected) return;
            const pos = chooseButtonPosition(btn, textarea);
            if (fixed) {
                btn.style.left = pos.left + 'px';
                btn.style.top = pos.top + 'px';
                return;
            }
            const containerRect = container.getBoundingClientRect();
            btn.style.left = (pos.left - containerRect.left + container.scrollLeft) + 'px';
            btn.style.top = (pos.top - containerRect.top + container.scrollTop) + 'px';
        };

        // chooseButtonPosition scans the page for obstacles — coalesce the
        // scroll/resize/observer storm into one update per frame
        let rafId = null;
        const update = () => {
            if (rafId) return;
            rafId = requestAnimationFrame(() => { rafId = null; reposition(); });
        };

        update();
        window.addEventListener('scroll', update, true);
        window.addEventListener('resize', update);
        const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
        if (resizeObserver) {
            resizeObserver.observe(textarea);
            resizeObserver.observe(btn);
            if (container) resizeObserver.observe(container);
        }
        const interval = setInterval(update, 750);

        return () => {
            window.removeEventListener('scroll', update, true);
            window.removeEventListener('resize', update);
            if (resizeObserver) resizeObserver.disconnect();
            clearInterval(interval);
            if (rafId) cancelAnimationFrame(rafId);
            if (btn.parentNode) btn.remove();
        };
    }

    function injectButton(textarea) {
        if (textarea.dataset.peDone) return;

        const btn = document.createElement('button');
        btn.className = 'pe-btn';
        btn.textContent = '✨';
        btn.title = 'Enhance prompt (Ctrl+Shift+E) — right-click for settings';

        const container = findContainer(textarea);
        const needsFixed = !container || getComputedStyle(container).overflow === 'hidden';
        let cleanup;

        if (needsFixed) {
            cleanup = positionButton(btn, textarea, null);
        } else {
            if (getComputedStyle(container).position === 'static') {
                container.style.position = 'relative';
            }
            cleanup = positionButton(btn, textarea, container);
        }

        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleClick(textarea, btn);
        };
        // The in-page route to settings, same as the inline translator. The menu command
        // is only a shortcut — Safari's Userscripts has none, and without this the API
        // key would be unchangeable there.
        btn.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            showSettingsModal(() => {});
        });
        setBtnState(btn); // restore ↩ if an undo is pending across a re-render

        textarea._peBtn = btn;
        textarea._peCleanup = cleanup;
        textarea.dataset.peDone = '1';
    }

    function cleanupTextarea(textarea) {
        if (!textarea) return;
        if (textarea._peCleanup) textarea._peCleanup();
        delete textarea._peBtn;
        delete textarea._peCleanup;
        textarea.removeAttribute('data-pe-done');
    }

    // ==========================================
    // Keyboard shortcut: Ctrl+Shift+E
    // ==========================================
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') {
            e.preventDefault();
            const textarea = getTextarea();
            if (textarea && textarea._peBtn) {
                handleClick(textarea, textarea._peBtn);
            }
        }
    });

    // ==========================================
    // Observer loop
    // ==========================================
    function checkForTextarea() {
        if (document.hidden) return;
        // isConnected (not document.contains) so shadow-DOM textareas aren't
        // treated as stale and re-injected on every check
        if (activeTextarea && !activeTextarea.isConnected) {
            cleanupTextarea(activeTextarea);
            activeTextarea = null;
        }
        const textarea = getTextarea();
        if (!textarea) return;
        if (activeTextarea && activeTextarea !== textarea) {
            cleanupTextarea(activeTextarea);
        }
        injectButton(textarea);
        activeTextarea = textarea;
        // Composer emptied (message sent / cleared) → the old undo is stale
        if (lastOriginal !== null && !getText(textarea).trim()) {
            lastOriginal = null;
            if (textarea._peBtn) setBtnState(textarea._peBtn);
        }
    }

    function init() {
        if (initialized) return;
        initialized = true;

        // GM_addStyle is manager-mediated and bypasses the page's style-src CSP;
        // a hand-appended <style> does not. Fall back for managers without it.
        if (typeof GM_addStyle !== 'function' || !GM_addStyle(STYLE)) {
            const style = document.createElement('style');
            style.textContent = STYLE;
            (document.head || document.documentElement).appendChild(style);
        }

        // The only other call site is gated on a missing API key, so without this the
        // settings become unreachable the moment a key is saved — no way to change the
        // key, endpoint, or model. Guarded: Safari's Userscripts has no menu commands.
        if (typeof GM_registerMenuCommand === 'function') {
            GM_registerMenuCommand('Prompt Enhancer settings', () => showSettingsModal(() => {}));
        }

        checkForTextarea();

        let timer = null;
        new MutationObserver(() => {
            if (timer) return;
            timer = setTimeout(() => { timer = null; checkForTextarea(); }, 200);
        }).observe(document.body, { childList: true, subtree: true });

        if (window.location.hostname.includes('gemini.google.com')) {
            setInterval(checkForTextarea, 1000);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
