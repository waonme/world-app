import type { ReactNode } from 'react'
import { useContext, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useMute } from '../../contexts/Mute'
import { syncSubject } from '../../lib/muteSubject'
import type { ApNoteSchema, AtprotoRecordSchema, Message, RerouteMessageSchema } from '@concrnt/worldlib'
import { Schemas } from '@concrnt/worldlib'
import { MarkdownMessage } from './MarkdownMessage'
import { GfmMessage } from './GfmMessage'
import { MfmMessage } from './MfmMessage'
import { PlaintextMessage } from './PlaintextMessage'
import { MediaMessage } from './MediaMessage'
import { ReplyMessage } from './ReplyMessage'
import { RerouteMessage } from './RerouteMessage'
import { LikeAssociation } from './LikeAssociation'
import { ReactionAssociation } from './ReactionAssociation'
import { ReplyAssociation } from './ReplyAssociation'
import { RerouteAssociation } from './RerouteAssociation'
import { MentionAssociation } from './MentionAssociation'
import { FollowAck } from './FollowAck'
import { LegacyNoteMessage } from './legacy/note'
import { OnelineMessage } from './OnelineMessage'
import { ActivitypubNote } from './ActivitypubNote'
import { ActivitypubNoteOneline } from './ActivitypubNoteOneline'
import { BlueskyRecord } from './BlueskyRecord'
import { BlueskyRecordOneline } from './BlueskyRecordOneline'
import { ErrorNotice } from './ErrorNotice'
import { MuteRowContext, MutedBar } from './MuteGate'
import { useResolvedMessage } from './resolved'

export { MessageSnapshotContext } from './resolved'

interface Props {
    uri?: string
    source?: string
    hint?: string
    content?: string
    oneline?: boolean
    forceExpanded?: boolean
    detail?: boolean
    rerouted?: Message<RerouteMessageSchema>
}

export const MessageContainer = (props: Props): ReactNode | null => {
    const { t } = useTranslation('', { keyPrefix: 'components.renderError' })
    const message = useResolvedMessage(props)
    const rowUri = useContext(MuteRowContext)
    const { decide } = useMute()
    const [revealed, setRevealed] = useState(false)

    if (!message) return <div>Message not found</div>

    // 一覧の行に埋め込まれた他人の投稿(リプライ先のプレビューなど)も、ミュート対象なら行本体と同じ扱いにする。
    // 行本体(rowUri)とリルート先(行の判定が既に含んでいる)は対象外
    if (rowUri !== undefined && message.uri !== rowUri && !props.rerouted) {
        const decision = decide(syncSubject(message))
        if (decision === 'hard') return null
        if (decision === 'soft' && !revealed) return <MutedBar onShow={() => setRevealed(true)} />
    }

    if (props.oneline) {
        if (message.schema === Schemas.apNote) {
            const noteMessage = message as Message<ApNoteSchema>
            return (
                <ActivitypubNoteOneline
                    noteURL={noteMessage.value.noteURL}
                    actorURL={noteMessage.value.actorURL}
                    message={noteMessage}
                />
            )
        }
        if (message.schema === Schemas.atprotoRecord) {
            const recordMessage = message as Message<AtprotoRecordSchema>
            return <BlueskyRecordOneline atUri={recordMessage.value.atUri} message={recordMessage} />
        }
        return <OnelineMessage message={message} />
    }

    switch (message.schema) {
        case Schemas.markdownMessage:
            return (
                <MarkdownMessage
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        case Schemas.gfmMessage:
            return (
                <GfmMessage
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        case Schemas.mfmMessage:
            return (
                <MfmMessage
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        case Schemas.plaintextMessage:
            return (
                <PlaintextMessage
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        case Schemas.mediaMessage:
            return (
                <MediaMessage
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        case Schemas.replyMessage:
            return (
                <ReplyMessage
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        case Schemas.rerouteMessage:
            return <RerouteMessage message={message} />
        case Schemas.likeAssociation:
            return <LikeAssociation message={message} />
        case Schemas.reactionAssociation:
            return <ReactionAssociation message={message} />
        case Schemas.replyAssociation:
            return <ReplyAssociation message={message} />
        case Schemas.rerouteAssociation:
            return <RerouteAssociation message={message} />
        case Schemas.mentionAssociation:
            return <MentionAssociation message={message} />
        case Schemas.followAck:
            return <FollowAck message={message} />
        case Schemas.apNote: {
            const noteMessage = message as Message<ApNoteSchema>
            return (
                <ActivitypubNote
                    actorURL={noteMessage.value.actorURL}
                    noteURL={noteMessage.value.noteURL}
                    message={message}
                    forceExpanded={props.forceExpanded}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        }
        case Schemas.atprotoRecord: {
            const recordMessage = message as Message<AtprotoRecordSchema>
            return (
                <BlueskyRecord
                    atUri={recordMessage.value.atUri}
                    message={recordMessage}
                    detail={props.detail}
                    rerouted={props.rerouted}
                />
            )
        }
        case 'https://raw.githubusercontent.com/totegamma/concurrent-schemas/master/messages/note/0.0.1.json':
            return <LegacyNoteMessage message={message} forceExpanded={props.forceExpanded} detail={props.detail} />
        default:
            // 未対応スキーマの生JSONは開発者向け情報なので、1行表示+iボタンのドロワーで確認できるようにする
            return (
                <div
                    style={{
                        padding: '0 8px'
                    }}
                >
                    <ErrorNotice
                        message={t('unsupportedSchema')}
                        detail={`Unsupported message schema: ${message.schema}\n` + JSON.stringify(message, null, 2)}
                    />
                </div>
            )
    }
}
