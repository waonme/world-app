import type { ReactNode } from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MdDelete } from 'react-icons/md'
import { Button, IconButton, ListItem, Select, Text, TextArea, TextField, ToggleGroup, View } from '@concrnt/ui'
import { useClient } from '../contexts/Client'
import { useMute } from '../contexts/Mute'
import type { ExpiryOption, ImportProblem, MuteStrength } from '../lib/mute'
import { expiresAfter } from '../lib/mute'
import { shareText } from '../lib/share'
import { CCUserChip } from '../components/CCUserChip'
import { UserPicker } from '../components/UserPicker'
import { Drawer } from '../ui/Drawer'
import { Header } from '../ui/Header'
import { CssVar } from '../types/Theme'

const expiryOptions: ExpiryOption[] = ['never', 'day', 'week', 'month']
const strengths: MuteStrength[] = ['soft', 'hard']

export const MuteSettingsView = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings' })
    const [transfer, setTransfer] = useState<'export' | 'import'>()

    return (
        <View>
            <Header>{t('title')}</Header>
            <div
                style={{
                    flex: 1,
                    overflowY: 'auto',
                    touchAction: 'pan-y',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: CssVar.space(4),
                    padding: CssVar.space(4)
                }}
            >
                <Text variant="caption" style={{ color: CssVar.contentTextDim }}>
                    {t('localOnly')}
                </Text>
                <UsersSection />
                <WordsSection />
                <IconsSection />
                <Section title={t('transfer.title')}>
                    <div style={{ display: 'flex', gap: CssVar.space(2) }}>
                        <Button variant="outlined" onClick={() => setTransfer('export')} style={{ flex: 1 }}>
                            {t('transfer.export')}
                        </Button>
                        <Button variant="outlined" onClick={() => setTransfer('import')} style={{ flex: 1 }}>
                            {t('transfer.import')}
                        </Button>
                    </div>
                </Section>
            </div>
            <Drawer open={transfer === 'export'} onClose={() => setTransfer(undefined)}>
                <ExportPanel />
            </Drawer>
            <Drawer open={transfer === 'import'} onClose={() => setTransfer(undefined)}>
                <ImportPanel />
            </Drawer>
        </View>
    )
}

const Section = (props: { title: string; children: ReactNode }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: CssVar.space(2) }}>
        <Text variant="h3">{props.title}</Text>
        {props.children}
    </div>
)

// ---- 強さ・期限の選択 ----

const StrengthToggle = (props: { value: MuteStrength; onChange: (value: MuteStrength) => void }) => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.strength' })
    return (
        <ToggleGroup
            value={props.value}
            onChange={props.onChange}
            options={strengths.map((value) => ({ value, label: t(value) }))}
        />
    )
}

const ExpiryToggle = (props: { value: ExpiryOption; onChange: (value: ExpiryOption) => void }) => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.expiry' })
    return (
        <ToggleGroup
            value={props.value}
            onChange={props.onChange}
            options={expiryOptions.map((value) => ({ value, label: t(value) }))}
        />
    )
}

// 登録する前に選ぶ強さ・期限(ユーザー/ワードの追加フォームで共用)
const useAddOptions = () => {
    const [strength, setStrength] = useState<MuteStrength>('hard')
    const [expiry, setExpiry] = useState<ExpiryOption>('never')
    return { strength, setStrength, expiry, setExpiry }
}

// ---- 一覧の行 ----

interface RowProps {
    head: ReactNode
    strength?: MuteStrength
    // エポックms。nullは無期限
    expires: number | null
    onStrength?: (value: MuteStrength) => void
    onExpires: (value: number | null) => void
    onDelete: () => void
}

const MuteRow = (props: RowProps) => {
    const { t, i18n } = useTranslation('', { keyPrefix: 'views.muteSettings' })
    const [menu, setMenu] = useState<'strength' | 'expiry'>()

    const expiresText =
        props.expires === null
            ? t('expiry.never')
            : t('expiry.until', {
                  date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'medium' }).format(
                      props.expires
                  )
              })

    return (
        <div
            style={{
                display: 'flex',
                flexDirection: 'column',
                gap: CssVar.space(1),
                padding: CssVar.space(2),
                borderRadius: CssVar.round(1),
                border: `1px solid ${CssVar.divider}`
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: CssVar.space(1) }}>
                <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{props.head}</div>
                <IconButton title={t('delete')} onClick={props.onDelete}>
                    <MdDelete size={20} />
                </IconButton>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: CssVar.space(1) }}>
                {props.strength && props.onStrength && (
                    <Button variant="outlined" onClick={() => setMenu('strength')} style={{ fontSize: '0.875em' }}>
                        {t(`strength.${props.strength}`)}
                    </Button>
                )}
                <Button variant="outlined" onClick={() => setMenu('expiry')} style={{ fontSize: '0.875em' }}>
                    {expiresText}
                </Button>
            </div>
            <Select
                open={menu === 'strength'}
                onClose={() => setMenu(undefined)}
                title={t('strength.change')}
                options={strengths.map((value) => (
                    <ListItem
                        key={value}
                        onClick={() => {
                            props.onStrength?.(value)
                            setMenu(undefined)
                        }}
                    >
                        <Text>{t(`strength.${value}Description`)}</Text>
                    </ListItem>
                ))}
            />
            <Select
                open={menu === 'expiry'}
                onClose={() => setMenu(undefined)}
                title={t('expiry.change')}
                options={expiryOptions.map((value) => (
                    <ListItem
                        key={value}
                        onClick={() => {
                            // 今から数える。設定画面からは期限を短くすることも無期限に戻すこともできる
                            props.onExpires(expiresAfter(value, Date.now()))
                            setMenu(undefined)
                        }}
                    >
                        <Text>{t(`expiry.${value}`)}</Text>
                    </ListItem>
                ))}
            />
        </div>
    )
}

const Empty = (props: { children: ReactNode }) => (
    <Text variant="caption" style={{ color: CssVar.contentTextDim }}>
        {props.children}
    </Text>
)

// ccidはユーザーとして、それ以外(ActivityPubのactor URLやBlueskyのDID)はそのままの文字列で出す
const UserHead = (props: { id: string }) =>
    props.id.startsWith('con1') ? <CCUserChip ccid={props.id} avatar /> : <Text>{props.id}</Text>

// ---- ユーザー ----

const UsersSection = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.users' })
    const { rules, addUser, removeUser, updateUser } = useMute()
    const { strength, setStrength, expiry, setExpiry } = useAddOptions()
    const [id, setId] = useState('')

    const add = (target: string) => addUser(target, strength, expiresAfter(expiry, Date.now()))

    return (
        <Section title={t('title')}>
            {rules.users.length === 0 && <Empty>{t('empty')}</Empty>}
            {rules.users.map((rule) => (
                <MuteRow
                    key={rule.id}
                    head={<UserHead id={rule.id} />}
                    strength={rule.strength}
                    expires={rule.expires}
                    onStrength={(value) => updateUser(rule.id, { strength: value })}
                    onExpires={(value) => updateUser(rule.id, { expires: value })}
                    onDelete={() => removeUser(rule.id)}
                />
            ))}
            <StrengthToggle value={strength} onChange={setStrength} />
            <ExpiryToggle value={expiry} onChange={setExpiry} />
            <UserPicker selected={[]} setSelected={(picked) => picked.forEach(add)} />
            <div style={{ display: 'flex', gap: CssVar.space(1) }}>
                <TextField value={id} placeholder={t('idPlaceholder')} onChange={(e) => setId(e.target.value)} />
                <Button
                    disabled={id.trim() === ''}
                    onClick={() => {
                        add(id.trim())
                        setId('')
                    }}
                >
                    {t('add')}
                </Button>
            </div>
        </Section>
    )
}

// ---- ワード ----

const WordsSection = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.words' })
    const { rules, addWord, removeWord, updateWord } = useMute()
    const { strength, setStrength, expiry, setExpiry } = useAddOptions()
    const [text, setText] = useState('')

    return (
        <Section title={t('title')}>
            {rules.words.length === 0 && <Empty>{t('empty')}</Empty>}
            {rules.words.map((rule) => (
                <MuteRow
                    key={rule.text.toLowerCase()}
                    head={<Text>{rule.text}</Text>}
                    strength={rule.strength}
                    expires={rule.expires}
                    onStrength={(value) => updateWord(rule.text, { strength: value })}
                    onExpires={(value) => updateWord(rule.text, { expires: value })}
                    onDelete={() => removeWord(rule.text)}
                />
            ))}
            <StrengthToggle value={strength} onChange={setStrength} />
            <ExpiryToggle value={expiry} onChange={setExpiry} />
            <div style={{ display: 'flex', gap: CssVar.space(1) }}>
                <TextField value={text} placeholder={t('placeholder')} onChange={(e) => setText(e.target.value)} />
                <Button
                    disabled={text.trim() === ''}
                    onClick={() => {
                        addWord(text.trim(), strength, expiresAfter(expiry, Date.now()))
                        setText('')
                    }}
                >
                    {t('add')}
                </Button>
            </div>
        </Section>
    )
}

// ---- アイコン ----

const IconsSection = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.icons' })
    const { client } = useClient()
    const { rules, addIcon, removeIcon, updateIcon } = useMute()
    const [expiry, setExpiry] = useState<ExpiryOption>('never')
    const [notice, setNotice] = useState('')

    // 追加は「そのユーザーの今のアイコン」を登録する(別のアイコンに替わったら、新しい方は普通に表示される)
    const add = async (ccid: string) => {
        const user = await client.getUser(ccid).catch(() => null)
        const avatar = user?.profile.avatar
        if (!avatar) {
            setNotice(t('noIcon'))
            return
        }
        setNotice('')
        addIcon(ccid, avatar, expiresAfter(expiry, Date.now()))
    }

    return (
        <Section title={t('title')}>
            {rules.icons.length === 0 && <Empty>{t('empty')}</Empty>}
            {rules.icons.map((rule) => (
                <MuteRow
                    key={rule.user + '\u0000' + rule.icon}
                    head={<UserHead id={rule.user} />}
                    expires={rule.expires}
                    onExpires={(value) => updateIcon(rule.user, rule.icon, value)}
                    onDelete={() => removeIcon(rule.user, rule.icon)}
                />
            ))}
            <Empty>{t('hint')}</Empty>
            <ExpiryToggle value={expiry} onChange={setExpiry} />
            <UserPicker selected={[]} setSelected={(picked) => picked.forEach((ccid) => void add(ccid))} />
            {notice && <Empty>{notice}</Empty>}
        </Section>
    )
}

// ---- エクスポート ----

const ExportPanel = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.export' })
    const { exportJson } = useMute()
    // 開いた時点の内容を書き出す(期限切れは含まない)
    const [json] = useState(exportJson)
    const [copied, setCopied] = useState(false)

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: CssVar.space(2), padding: CssVar.space(4) }}>
            <Text variant="h3">{t('title')}</Text>
            <Text variant="caption" style={{ color: CssVar.contentTextDim }}>
                {t('description')}
            </Text>
            <TextArea value={json} rows={10} monospace />
            <div style={{ display: 'flex', gap: CssVar.space(2) }}>
                <Button
                    style={{ flex: 1 }}
                    onClick={() => {
                        void navigator.clipboard.writeText(json)
                        setCopied(true)
                        setTimeout(() => setCopied(false), 2000)
                    }}
                >
                    {copied ? t('copied') : t('copy')}
                </Button>
                <Button variant="outlined" style={{ flex: 1 }} onClick={() => shareText(json).catch(() => {})}>
                    {t('share')}
                </Button>
            </div>
        </div>
    )
}

// ---- インポート ----

type ImportResult =
    | { kind: 'error'; error: string }
    | { kind: 'done'; imported: number; expired: number; problems: ImportProblem[] }

const ImportPanel = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.muteSettings.import' })
    const { importJson, importLines } = useMute()
    const [mode, setMode] = useState<'json' | 'lines'>('json')
    const [text, setText] = useState('')
    const { strength, setStrength, expiry, setExpiry } = useAddOptions()
    const [result, setResult] = useState<ImportResult>()

    const run = () => {
        if (mode === 'lines') {
            // 画面で選んだ強さ・期限を全行に当てる
            const imported = importLines(text, strength, expiresAfter(expiry, Date.now()))
            setResult({ kind: 'done', imported, expired: 0, problems: [] })
            return
        }
        const res = importJson(text)
        setResult(res.ok ? { kind: 'done', ...res } : { kind: 'error', error: res.error })
    }

    return (
        <div
            style={{
                flex: 1,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: CssVar.space(2),
                padding: CssVar.space(4)
            }}
        >
            <Text variant="h3">{t('title')}</Text>
            <ToggleGroup
                value={mode}
                onChange={(value) => {
                    setMode(value)
                    setResult(undefined)
                }}
                options={[
                    { value: 'json', label: t('mode.json') },
                    { value: 'lines', label: t('mode.lines') }
                ]}
            />
            <Text variant="caption" style={{ color: CssVar.contentTextDim }}>
                {t(mode === 'json' ? 'jsonDescription' : 'linesDescription')}
            </Text>
            <TextArea
                value={text}
                rows={8}
                monospace={mode === 'json'}
                placeholder={t(mode === 'json' ? 'jsonPlaceholder' : 'linesPlaceholder')}
                onChange={(e) => {
                    setText(e.target.value)
                    setResult(undefined)
                }}
            />
            {mode === 'lines' && (
                <>
                    <StrengthToggle value={strength} onChange={setStrength} />
                    <ExpiryToggle value={expiry} onChange={setExpiry} />
                </>
            )}
            <Button disabled={text.trim() === ''} onClick={run}>
                {t('run')}
            </Button>
            {result?.kind === 'error' && (
                <Text style={{ color: CssVar.contentLink }}>{t(`error.${result.error}`)}</Text>
            )}
            {result?.kind === 'done' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: CssVar.space(1) }}>
                    <Text>{t('imported', { count: result.imported })}</Text>
                    {result.expired > 0 && (
                        <Text variant="caption">{t('expiredSkipped', { count: result.expired })}</Text>
                    )}
                    {result.problems.length > 0 && (
                        <>
                            <Text>{t('problems', { count: result.problems.length })}</Text>
                            {result.problems.map((p) => (
                                <Text key={`${p.section}:${p.index}`} variant="caption">
                                    {`${t(`section.${p.section}`)}: ${p.name} — ${t(`reason.${p.reason}`)}`}
                                </Text>
                            ))}
                        </>
                    )}
                </div>
            )}
        </div>
    )
}
