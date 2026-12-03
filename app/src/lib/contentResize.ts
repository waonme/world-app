// スクロールコンテナの内容の大きさが変わったことを知らせる(タイムラインの追い読み判定の再実行に使う)。
// Reactにもアプリにも依存させない: tests/contentResize.test.mjs がNodeの型ストリップでこのファイルを直接読むので、
// importを持たず、enum等の消去できない構文も使わない。
//
// ResizeObserverはコンテナ自身の大きさしか見ないので、中身が伸び縮みしてscrollHeightだけが変わっても発火しない。
// そこで直下の子(行・読み込み表示・末尾表示)を個別に観察する。子の出入り(行の追加や、
// Suspenseの解決でミュート行が消える等)はMutationObserverで拾い、観察対象を付け替えてonChangeも呼ぶ。
// observe直後にも、直下に子があれば1回呼ばれる。返り値を呼ぶと観察を止める
export const observeContentResize = (container: HTMLElement, onChange: () => void): (() => void) => {
    const resize = new ResizeObserver(() => {
        onChange()
    })
    const observed = new Set<Element>()

    const syncChildren = () => {
        const current = new Set(Array.from(container.children))
        for (const child of observed) {
            if (current.has(child)) continue
            resize.unobserve(child)
            observed.delete(child)
        }
        for (const child of current) {
            if (observed.has(child)) continue
            resize.observe(child)
            observed.add(child)
        }
    }

    const mutation = new MutationObserver(() => {
        syncChildren()
        onChange()
    })

    syncChildren()
    mutation.observe(container, { childList: true })

    return () => {
        mutation.disconnect()
        resize.disconnect()
        observed.clear()
    }
}
