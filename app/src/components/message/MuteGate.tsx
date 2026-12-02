import type { ReactNode } from 'react'
import { createContext, use, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, CssVar, Text } from '@concrnt/ui'
import { useClient } from '../../contexts/Client'
import { useMute } from '../../contexts/Mute'
import type { MuteSubject } from '../../lib/mute'
import type { SubjectSource } from '../../lib/muteSubject'
import { messageSubject, syncSubject } from '../../lib/muteSubject'
import { useResolvedMessage } from './resolved'

// 投稿を一覧に渡す共通の通り道。ミュートの判定はここ(と、非Reactの呼び出し側が使う同じdecide)だけで行い、
// 一覧ごとには実装しない。通知の一覧(NotificationTimeline)は通さない: 通知はミュートで落とさない。
//
// frameは行の枠(余白・区切り線など)。hardのときは枠ごと描かず、行が痕跡を残さない。
// softのときは枠の中身だけを1行に畳む

type Frame = (inner: ReactNode) => ReactNode

// 行本体の投稿のuri。行の中に埋め込まれた投稿(リプライ先のプレビューなど)をMessageContainerが見分けて、
// 同じミュート判定にかけるために使う。行の外(個別投稿ページ・通知)には提供しない
export const MuteRowContext = createContext<string | undefined>(undefined)

interface GateProps {
    subject: MuteSubject
    frame?: Frame
    children: ReactNode
}

export const MuteGate = (props: GateProps): ReactNode => {
    const { decide } = useMute()
    // 開いた行だけ。再読み込み(再マウント)で畳み直す
    const [revealed, setRevealed] = useState(false)
    const frame: Frame = props.frame ?? ((inner) => inner)

    const decision = decide(props.subject)
    if (decision === 'hard') return null
    if (decision === 'soft' && !revealed) return frame(<MutedBar onShow={() => setRevealed(true)} />)
    return frame(props.children)
}

// 畳んだ行。誰を・どの語をミュートしたかは出さない
export const MutedBar = (props: { onShow: () => void }) => {
    const { t } = useTranslation('', { keyPrefix: 'components.mutedMessage' })
    return (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: `${CssVar.space(1)} 0`
            }}
        >
            <Text variant="caption" style={{ color: CssVar.contentTextDim }}>
                {t('title')}
            </Text>
            <Button
                variant="text"
                onClick={(e) => {
                    e.stopPropagation()
                    props.onShow()
                }}
            >
                {t('show')}
            </Button>
        </div>
    )
}

// 取得が要る判定情報(Promise)を待ってから判定する。呼び出し側のSuspense境界の中で使う
export const SubjectMuteGate = (props: Omit<GateProps, 'subject'> & { subject: SubjectSource }): ReactNode => {
    const subject = props.subject instanceof Promise ? use(props.subject) : props.subject
    return (
        <MuteGate subject={subject} frame={props.frame}>
            {props.children}
        </MuteGate>
    )
}

interface MessageGateProps {
    uri?: string
    source?: string
    hint?: string
    // 静的タイムラインの同梱コンテンツ。レンダーごとにパースし直すので、取得を伴う判定はしない
    content?: string
    frame?: Frame
    children: ReactNode
}

// 一覧の行(Concrntの投稿)。投稿を解決し、そのリルート先やブリッジ経由の本文まで含めて判定する。
// 呼び出し側のSuspense境界の中で使い、fallbackにも同じ枠を使う
export const MessageMuteGate = (props: MessageGateProps): ReactNode => {
    const { client } = useClient()
    const message = useResolvedMessage(props)
    const subject: SubjectSource = !message
        ? { authors: [], texts: [] }
        : props.content
          ? syncSubject(message)
          : messageSubject(client, message)
    return (
        <MuteRowContext.Provider value={message?.uri}>
            <SubjectMuteGate subject={subject} frame={props.frame}>
                {props.children}
            </SubjectMuteGate>
        </MuteRowContext.Provider>
    )
}
