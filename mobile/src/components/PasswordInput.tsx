import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { colors, radius } from '../theme/tokens';

/**
 * A password TextInput with a "Show"/"Hide" toggle overlaid on the right.
 * A themed text label, not a bare eye emoji — matches RowActionButton's own
 * convention (see its doc comment): an emoji renders in the OS's own
 * full-color style regardless of this app's palette.
 *
 * The box itself is drawn exactly like `FormField` — same `tone` families,
 * same border colour/width/radius, same height and white fill — so a
 * password sitting next to a username on Login reads as the same control.
 * It previously used a 1px hairline with no background, which made it look
 * transparent beside FormField's 1.5px espresso rule on white.
 */
export function PasswordInput({
  value,
  onChangeText,
  placeholder,
  label,
  hint,
  tone = 'student',
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  /**
   * Optional heading above the box, drawn exactly like `FormField`'s. Pass
   * it on any screen whose other fields are labelled — an unlabelled box
   * sitting in a column of labelled ones reads as something other than a
   * field.
   */
  label?: string;
  /** Small helper line under the field, as in `FormField`. */
  hint?: string;
  /** Which artboard family this field belongs to — see `FormField`. */
  tone?: 'student' | 'admin';
}) {
  const [visible, setVisible] = useState(false);

  const box = (
    <View className="justify-center">
      <TextInput
        placeholderTextColor={colors.textSecondary}
        style={{
          borderStyle: 'solid',
          borderColor: tone === 'admin' ? colors.borderChip : colors.espresso,
          borderWidth: 1.5,
          borderRadius: tone === 'admin' ? radius.lg : radius.xl,
          // Room for the Show/Hide label on the right, mirroring
          // FormField's own horizontal padding on the left.
          paddingRight: 64,
          ...(tone === 'student' ? { height: 54, paddingLeft: 18 } : null),
        }}
        className={`${tone === 'admin' ? 'h-field pl-md' : ''} text-body-lg bg-surface text-text-primary`}
        accessibilityLabel={label ?? placeholder}
        placeholder={placeholder}
        secureTextEntry={!visible}
        value={value}
        onChangeText={onChangeText}
      />
      <Pressable
        onPress={() => setVisible((current) => !current)}
        hitSlop={8}
        className="absolute right-4"
        accessibilityRole="button"
        accessibilityLabel={visible ? 'Hide password' : 'Show password'}
      >
        <Text className="text-label text-link">{visible ? 'Hide' : 'Show'}</Text>
      </Pressable>
    </View>
  );

  if (!label && !hint) {
    return box;
  }

  return (
    <View className="gap-xs">
      {label ? <Text className="text-label text-text-body">{label}</Text> : null}
      {box}
      {hint ? <Text className="text-caption text-text-secondary">{hint}</Text> : null}
    </View>
  );
}
