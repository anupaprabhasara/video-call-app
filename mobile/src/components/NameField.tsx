// "Your name": required before starting or joining; shown to everyone in the call.
import { StyleSheet, Text, TextInput, View } from 'react-native'
import { NAME_MAX_LENGTH } from '../names'
import { type Theme, type } from '../theme'

export function NameField({
  theme,
  value,
  onChange,
  error,
  onSubmit,
  autoFocus,
}: {
  theme: Theme
  value: string
  onChange: (value: string) => void
  error: string | null
  onSubmit?: () => void
  autoFocus?: boolean
}) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: theme.label2 }]}>Your name</Text>
      <TextInput
        accessibilityLabel="Your name"
        accessibilityHint="Shown to everyone in the call."
        value={value}
        onChangeText={onChange}
        placeholder="Name others will see"
        placeholderTextColor={theme.label3}
        autoComplete="name"
        textContentType="name"
        autoCapitalize="words"
        autoCorrect={false}
        // A little room over the limit, so pasted text is trimmed rather than cut off silently.
        maxLength={NAME_MAX_LENGTH * 4}
        returnKeyType="next"
        onSubmitEditing={onSubmit}
        submitBehavior={onSubmit ? 'submit' : 'blurAndSubmit'}
        autoFocus={autoFocus}
        selectionColor={theme.blue}
        style={[
          styles.input,
          { backgroundColor: theme.fill, color: theme.label },
          error ? { borderColor: theme.red } : null,
        ]}
      />
      {error && (
        <Text style={[type.subhead, { color: theme.red }]} accessibilityRole="alert">
          {error}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  field: { gap: 6, alignSelf: 'stretch' },
  label: { fontSize: 13, fontWeight: '600', letterSpacing: 0.2, marginLeft: 4 },
  input: {
    minHeight: 50,
    borderRadius: 14,
    paddingHorizontal: 16,
    fontSize: 17,
    borderWidth: 1,
    borderColor: 'transparent',
  },
})
