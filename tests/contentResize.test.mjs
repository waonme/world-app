import assert from 'node:assert/strict'
import test from 'node:test'
import { URL } from 'node:url'

// タイムラインの追い読み判定を、内容の大きさが変わったときにやり直すための観察の結線。
// Nodeの型ストリップでTypeScriptソースをそのまま読む(importを持たないモジュール)。
// NodeにはResizeObserver/MutationObserverが無いので、呼び出しを記録する偽物を差し込み、
// 「どの要素を観察し、どのときにonChangeを呼び、止めたら何が外れるか」を見る(実ブラウザでの発火そのものは見ない)
const { observeContentResize } = await import(new URL('../app/src/lib/contentResize.ts', import.meta.url).href)

class FakeResizeObserver {
    constructor(callback) {
        this.callback = callback
        this.targets = new Set()
        this.disconnected = false
    }
    observe(target) {
        this.targets.add(target)
    }
    unobserve(target) {
        this.targets.delete(target)
    }
    disconnect() {
        this.targets.clear()
        this.disconnected = true
    }
    fire() {
        this.callback([], this)
    }
}

class FakeMutationObserver {
    constructor(callback) {
        this.callback = callback
        this.observing = undefined
        this.disconnected = false
    }
    observe(target, options) {
        this.observing = { target, options }
    }
    disconnect() {
        this.disconnected = true
    }
    fire() {
        this.callback([], this)
    }
}

// 偽物を差し込んで走らせ、終わったら元に戻す
const withObservers = (run) => {
    const saved = { ResizeObserver: globalThis.ResizeObserver, MutationObserver: globalThis.MutationObserver }
    const created = { resize: [], mutation: [] }
    globalThis.ResizeObserver = class extends FakeResizeObserver {
        constructor(callback) {
            super(callback)
            created.resize.push(this)
        }
    }
    globalThis.MutationObserver = class extends FakeMutationObserver {
        constructor(callback) {
            super(callback)
            created.mutation.push(this)
        }
    }
    try {
        run(created)
    } finally {
        globalThis.ResizeObserver = saved.ResizeObserver
        globalThis.MutationObserver = saved.MutationObserver
    }
}

test('observeContentResize: watches each direct child of the container (the container itself does not see scrollHeight change)', () => {
    withObservers(({ resize, mutation }) => {
        const [a, b] = [{ id: 'a' }, { id: 'b' }]
        const container = { children: [a, b] }
        observeContentResize(container, () => {})
        assert.equal(resize.length, 1)
        // コンテナ自身を観察してもscrollHeightの変化は拾えないので、直下の子を観察する
        assert.deepEqual([...resize[0].targets], [a, b])
        // 子の出入りだけを見る(孫の変化まで拾うと発火が増える)
        assert.deepEqual(mutation[0].observing, { target: container, options: { childList: true } })
    })
})

test('observeContentResize: a resize of a child calls onChange', () => {
    withObservers(({ resize }) => {
        let calls = 0
        observeContentResize({ children: [{}] }, () => calls++)
        resize[0].fire()
        resize[0].fire()
        assert.equal(calls, 2)
    })
})

test('observeContentResize: a child removed from the container (muted row) calls onChange and is unobserved', () => {
    withObservers(({ resize, mutation }) => {
        const [skeleton, divider, row] = [{ id: 's' }, { id: 'd' }, { id: 'r' }]
        const container = { children: [skeleton, divider, row] }
        let calls = 0
        observeContentResize(container, () => calls++)
        // Suspenseが解決してハードミュートの行(枠と区切り線)がDOMから消える
        container.children = [row]
        mutation[0].fire()
        assert.equal(calls, 1)
        assert.deepEqual([...resize[0].targets], [row])
    })
})

test('observeContentResize: a child added to the container is observed from then on', () => {
    withObservers(({ resize, mutation }) => {
        const [a, b] = [{ id: 'a' }, { id: 'b' }]
        const container = { children: [a] }
        let calls = 0
        observeContentResize(container, () => calls++)
        container.children = [a, b]
        mutation[0].fire()
        assert.equal(calls, 1)
        assert.deepEqual([...resize[0].targets], [a, b])
        // 既に観察している子は付け直さない(同じ要素が重複しない)
        mutation[0].fire()
        assert.deepEqual([...resize[0].targets], [a, b])
    })
})

test('observeContentResize: the returned function stops both observers', () => {
    withObservers(({ resize, mutation }) => {
        const stop = observeContentResize({ children: [{}, {}] }, () => {})
        assert.equal(resize[0].disconnected, false)
        stop()
        assert.equal(resize[0].disconnected, true)
        assert.equal(resize[0].targets.size, 0)
        assert.equal(mutation[0].disconnected, true)
    })
})
