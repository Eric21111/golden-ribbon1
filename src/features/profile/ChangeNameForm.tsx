import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';

import { AppButton } from '@/components/AppButton';
import { ActionButtonRow } from '@/components/dashboard/ActionButtonRow';
import { FormField } from '@/components/FormField';
import { colors, spacing } from '@/constants/theme';
import { useAuth } from '@/features/auth/AuthProvider';
import { changeNameSchema, type ChangeNameValues } from '@/features/profile/changeNameSchema';
import { queryKeys } from '@/lib/queryKeys';
import { getChangeNameErrorMessage } from '@/lib/errors';
import { changeOwnName } from '@/services/accountService';
import type { ProfileWithBranch } from '@/types/models';
import type { SheetGuardState } from '@/hooks/useSheetGuard';

type ChangeNameFormProps = {
  currentName: string;
  /** The name was saved. When given, it is called at once (the sheet closes and confirms it). */
  onSuccess?: () => void;
  /** In a sheet: what it holds (typed input, a save in flight), so every way of closing it can ask first (useSheetGuard). */
  onGuardChange?: (state: SheetGuardState) => void;

  onCancel?: () => void;
  labelStyle?: StyleProp<TextStyle>;
  inputStyle?: StyleProp<TextStyle>;
  errorStyle?: StyleProp<TextStyle>;
  successStyle?: StyleProp<TextStyle>;
  buttonLabelStyle?: StyleProp<TextStyle>;
  accentColor?: string;
  /** Lets a role-specific design system (e.g. the Manager premium buttons) replace the default AppButton. */
  renderSubmitButton?: (args: { loading: boolean; disabled: boolean; onPress: () => void }) => ReactNode;
  renderCancelButton?: (args: { disabled: boolean; onPress: () => void }) => ReactNode;
};

export function ChangeNameForm({
  currentName,
  onSuccess,
  onGuardChange,
  onCancel,
  labelStyle,
  inputStyle,
  errorStyle,
  successStyle,
  buttonLabelStyle,
  accentColor,
  renderSubmitButton,
  renderCancelButton,
}: ChangeNameFormProps) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const lock = useRef(false);
  const [success, setSuccess] = useState('');
  const schema = useMemo(() => changeNameSchema(currentName), [currentName]);
  const { control, handleSubmit, reset, setError, formState } = useForm<ChangeNameValues>({
    resolver: zodResolver(schema),
    defaultValues: { full_name: currentName },
  });

  useEffect(() => {
    onGuardChange?.({ dirty: formState.isDirty, busy: formState.isSubmitting });
  }, [onGuardChange, formState.isDirty, formState.isSubmitting]);

  const submit = async (values: ChangeNameValues) => {
    if (lock.current) return;
    lock.current = true;
    setSuccess('');
    try {
      const fullName = await changeOwnName(values.full_name);
      const userId = session?.user.id;
      if (userId) {
        queryClient.setQueryData<ProfileWithBranch | undefined>(
          queryKeys.profile(userId),
          (prev) => (prev ? { ...prev, full_name: fullName } : prev),
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.profile(userId) });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.employees });
      reset({ full_name: fullName });
      if (onSuccess) onSuccess();
      else setSuccess('Name updated.');
    } catch (error) {
      setError('root', { message: getChangeNameErrorMessage(error) });
    } finally {
      lock.current = false;
    }
  };

  return (
    <View style={styles.form}>
      <Controller
        control={control}
        name="full_name"
        render={({ field, fieldState }) => (
          <FormField
            label="Full name"
            required
            value={field.value}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            error={fieldState.error?.message}
            autoCapitalize="words"
            autoCorrect={false}
            autoComplete="name"
            textContentType="name"
            labelStyle={labelStyle}
            errorStyle={errorStyle}
            accentColor={accentColor}
            style={inputStyle}
          />
        )}
      />
      {formState.errors.root?.message ? (
        <Text style={[styles.error, errorStyle]}>{formState.errors.root.message}</Text>
      ) : null}
      {success ? <Text style={[styles.success, successStyle]}>{success}</Text> : null}
      <ActionButtonRow gap={spacing.sm}>
        {onCancel ? (
          renderCancelButton ? (
            renderCancelButton({ disabled: formState.isSubmitting, onPress: onCancel })
          ) : (
            <AppButton
              label="Cancel"
              variant="secondary"
              disabled={formState.isSubmitting}
              onPress={onCancel}
              labelStyle={buttonLabelStyle}
            />
          )
        ) : null}
        {renderSubmitButton ? (
          renderSubmitButton({
            loading: formState.isSubmitting,
            disabled: formState.isSubmitting,
            onPress: handleSubmit(submit),
          })
        ) : (
          <AppButton
            label="Save"
            loading={formState.isSubmitting}
            disabled={formState.isSubmitting}
            onPress={handleSubmit(submit)}
            labelStyle={buttonLabelStyle}
          />
        )}
      </ActionButtonRow>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 14, paddingBottom: 8 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  success: { color: colors.success, fontSize: 14, lineHeight: 20, fontWeight: '700' },
});
