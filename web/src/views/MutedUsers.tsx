import { Text } from '@concrnt/ui'
import { useTranslation } from 'react-i18next'
import { usePreference } from '../contexts/Preference'
import { CssVar } from '../types/Theme'
import { Header } from '../components/Header'
import { View } from '../components/View'
import { CCUserChip } from '../components/CCUserChip'

export const MutedUsersView = () => {
    const { t } = useTranslation('', { keyPrefix: 'views.mutedUsers' })
    const [mutedUsers, setMutedUsers] = usePreference('mutedUsers')
    // app/は強さ・期限つきのミュートをオブジェクトとして同じ配列に置く(同じ設定ドキュメントを読む)。
    // この画面で扱えるのは文字列(ccid)だけなので、それ以外は出さず、解除のときも配列に残す
    const ccids = mutedUsers.filter((e): e is string => typeof e === 'string')

    return (
        <View>
            <Header>{t('title')}</Header>
            <div
                style={{
                    flex: 1,
                    overflowY: 'auto',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignContent: 'flex-start',
                    gap: CssVar.space(2),
                    padding: CssVar.space(4)
                }}
            >
                {ccids.length === 0 && <Text style={{ color: CssVar.contentTextDim }}>{t('empty')}</Text>}
                {ccids.map((ccid) => (
                    <CCUserChip
                        key={ccid}
                        ccid={ccid}
                        avatar
                        onDelete={() => setMutedUsers(mutedUsers.filter((e) => e !== ccid))}
                    />
                ))}
            </div>
        </View>
    )
}
