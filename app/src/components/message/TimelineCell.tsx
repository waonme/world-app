import type { ReactNode } from 'react'
import { memo, Suspense } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import type { FallbackProps } from 'react-error-boundary'
import type { ChunklineItem } from '@concrnt/client'
import { CssVar, Divider } from '@concrnt/ui'
import { MessageContainer } from './main'
import { MessageMuteGate } from './MuteGate'
import { MessageSkeleton } from './MessageSkeleton'
import { RenderError } from './RenderError'

// タイムラインの行の枠。ミュートで行ごと消せるよう、余白と区切り線も枠の側に含める
const frame = (inner: ReactNode): ReactNode => (
    <>
        <div
            style={{
                padding: `0 ${CssVar.space(2)}`,
                contentVisibility: 'auto',
                containIntrinsicSize: 'auto 120px',
                // スキップ中(画面外・Activity復帰直後)の行がflexで縮むと、Chromium系では復帰時に
                // 内容高が画面に満たずスクロール位置が0にクランプされる
                flexShrink: 0
            }}
        >
            {inner}
        </div>
        <Divider inset />
    </>
)

const CellError = (props: FallbackProps) => (
    <>
        <RenderError {...props} />
        <Divider inset />
    </>
)

interface Props {
    item: ChunklineItem
    // 項目が更新されたときにmemoを破って描き直すための値
    lastUpdate: number
}

// 投稿を並べる一覧(タイムライン・プロフィールの投稿一覧)の1行。投稿をここでミュート判定を通してから描く
export const TimelineCell = memo<Props>(({ item }: Props) => {
    return (
        <ErrorBoundary FallbackComponent={CellError}>
            <Suspense key={item.href ?? 'content'} fallback={frame(<MessageSkeleton />)}>
                <MessageMuteGate uri={item.href} source={item.source} content={item.content} frame={frame}>
                    <MessageContainer uri={item.href} source={item.source} content={item.content} />
                </MessageMuteGate>
            </Suspense>
        </ErrorBoundary>
    )
})
TimelineCell.displayName = 'TimelineCell'
