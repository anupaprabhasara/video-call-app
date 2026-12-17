import { Redirect } from 'expo-router'

/** Unknown links (e.g. an old web URL) go to the start screen. */
export default function NotFound() {
  return <Redirect href="/" />
}
