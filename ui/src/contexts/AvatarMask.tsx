import { createContext, useContext, type ReactNode } from 'react'

// Returns true when the avatar for (ccid, src) must be drawn with the default appearance instead of the image.
// src is the raw image reference the Avatar was asked to draw (before any image proxy).
export type AvatarMask = (ccid: string, src: string | undefined) => boolean

const AvatarMaskContext = createContext<AvatarMask | undefined>(undefined)

// The app wraps its tree with this to replace specific avatar images (e.g. user-muted icons).
// Without a provider every avatar is drawn as is.
export const AvatarMaskProvider = (props: { mask: AvatarMask; children: ReactNode }) => {
    return <AvatarMaskContext.Provider value={props.mask}>{props.children}</AvatarMaskContext.Provider>
}

export const useAvatarMask = (): AvatarMask | undefined => useContext(AvatarMaskContext)
