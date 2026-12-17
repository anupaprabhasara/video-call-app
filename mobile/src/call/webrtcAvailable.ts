import { NativeModules } from 'react-native'

/**
 * False in Expo Go, which does not include react-native-webrtc's native code.
 * Calls need the installed app (an APK from EAS, or a development build).
 */
export const webrtcAvailable = NativeModules.WebRTCModule != null
