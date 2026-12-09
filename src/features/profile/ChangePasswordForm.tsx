import { PinField, type PinFieldHandle } from '@/components/PinField';
import { useSheetScrollToTop } from '@/components/BottomSheet';
import { zodResolver } from '@hookform/resolvers/zod';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';

import { AppButton } from '@/components/AppButton';
import { ActionButtonRow } from '@/components/dashboard/ActionButtonRow';
import { managerColors } from '@/components/dashboard/theme';
import { colors, spacing } from '@/constants/theme';
import {
  currentPinStepSchema,
  newPinStepSchema,
  type ChangePasswordValues,
} from '@/features/profile/changePasswordSchema';
import { StepIndicator } from '@/features/profile/StepIndicator';
import { getChangePasswordErrorMessage } from '@/lib/errors';
import { changeOwnPassword, verifyOwnPassword } from '@/services/accountService';
import type { SheetGuardState } from '@/hooks/useSheetGuard';

type ButtonRenderArgs = {
  loading?: boolean;
  disabled: boolean;
  onPress: () => void;
  label: string;
};

type ChangePasswordFormProps = {
  /** The PIN was changed. When given, it is called at once (the sheet closes and confirms it); the form is left as it is. */
  onSuccess?: () => void;
  /** In a sheet: what it holds (typed input, a save in flight), so every way of closing it can ask first (useSheetGuard). */
  onGuardChange?: (state: SheetGuardState) => void;

  onCancel?: () => void;
  hintStyle?: StyleProp<TextStyle>;
  labelStyle?: StyleProp<TextStyle>;
  inputStyle?: StyleProp<TextStyle>;
  errorStyle?: StyleProp<TextStyle>;
  successStyle?: StyleProp<TextStyle>;
  buttonLabelStyle?: StyleProp<TextStyle>;
  accentColor?: string;
  renderSubmitButton?: (args: ButtonRenderArgs) => ReactNode;
  renderCancelButton?: (args: ButtonRenderArgs) => ReactNode;
};

export function ChangePasswordForm({
  onSuccess,
  onGuardChange,
  onCancel,
  labelStyle,
  errorStyle,
  successStyle,
  buttonLabelStyle,
  accentColor = managerColors.royalBlue,
  renderSubmitButton,
  renderCancelButton,
}: ChangePasswordFormProps) {
  const scrollToTop = useSheetScrollToTop();
  const lock = useRef(false);
  const newPinRef = useRef<PinFieldHandle>(null);
  const confirmPinRef = useRef<PinFieldHandle>(null);
  const focusNewPin = useRef(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [verifying, setVerifying] = useState(false);
  const [success, setSuccess] = useState('');

  const { control, handleSubmit, reset, setError, clearErrors, getValues, formState } =
    useForm<ChangePasswordValues>({
      defaultValues: { current_password: '', new_password: '', confirm_password: '' },
    });

  const continueFromCurrent = handleSubmit(async () => {
    if (lock.current) return;
    const parsed = currentPinStepSchema.safeParse({
      current_password: getValues('current_password'),
    });
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Current PIN is required.';
      setError('current_password', { message });
      return;
    }

    lock.current = true;
    setVerifying(true);
    clearErrors();
    try {
      await verifyOwnPassword(parsed.data.current_password);
      focusNewPin.current = true;
      setStep(2);
      scrollToTop();
    } catch (error) {
      const message = getChangePasswordErrorMessage(error);
      if (message === 'Current PIN is incorrect.') {
        setError('current_password', { message: 'Current PIN is incorrect.' });
      } else {
        setError('root', { message });
      }
    } finally {
      setVerifying(false);
      lock.current = false;
    }
  });

  const submitNewPin = handleSubmit(async (values) => {
    if (lock.current) return;
    const parsed = newPinStepSchema.safeParse(values);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path[0];
        if (path === 'new_password' || path === 'confirm_password') {
          setError(path, { message: issue.message });
        } else {
          setError('root', { message: issue.message });
        }
      }
      return;
    }

    lock.current = true;
    setSuccess('');
    clearErrors();
    try {
      await changeOwnPassword(parsed.data.current_password, parsed.data.new_password);
      // in a sheet, the sheet closes and confirms it: nothing is cleared or stepped back first
      if (onSuccess) {
        onSuccess();
        return;
      }
      reset({ current_password: '', new_password: '', confirm_password: '' });
      setStep(1);
      setSuccess('PIN updated.');
    } catch (error) {
      const message = getChangePasswordErrorMessage(error);
      if (message === 'Current PIN is incorrect.') {
        setStep(1);
        scrollToTop();
        setError('current_password', { message: 'Current PIN is incorrect.' });
      } else if (message === 'New PIN must be different from the current PIN.') {
        setError('new_password', { message: 'Choose a different PIN.' });
      } else {
        setError('root', { message });
      }
    } finally {
      lock.current = false;
    }
  });

  const busy = verifying || formState.isSubmitting;
  const dirty = formState.isDirty || step === 2;
  useEffect(() => {
    onGuardChange?.({ dirty, busy });
  }, [onGuardChange, dirty, busy]);
  useEffect(() => {
    if (step === 2 && !busy && focusNewPin.current) {
      newPinRef.current?.focus();
      focusNewPin.current = false;
    }
  }, [step, busy]);
  const secondaryLabel = step === 1 ? 'Cancel' : 'Back';
  const primaryLabel = step === 1 ? 'Continue' : 'Update';
  const onSecondary = () => {
    if (busy) return;
    if (step === 2) {
      clearErrors();
      setStep(1);
      scrollToTop();
      return;
    }
    onCancel?.();
  };
  const onPrimary = () => {
    if (busy || lock.current) return;
    if (step === 1) void continueFromCurrent();
    else void submitNewPin();
  };

  return (
    <View style={styles.form}>
      <StepIndicator step={step} labels={{ 1: 'Current PIN', 2: 'New PIN' }} />

      {step === 1 ? (
        <Controller
          control={control}
          name="current_password"
          render={({ field, fieldState }) => (
            <PinField
              label="Current PIN"
              returnKeyType="next"
              disabled={busy}
              onSubmitEditing={onPrimary}
              value={field.value}
              onChangeText={(next) => {
                field.onChange(next);
                clearErrors('current_password');
              }}
              error={fieldState.error?.message}

              required
              accentColor={accentColor}
              labelStyle={labelStyle}
              errorStyle={errorStyle}
            />
          )}
        />
      ) : (
        <View style={styles.fields}>
          <Controller
            control={control}
            name="new_password"
            render={({ field, fieldState }) => (
              <PinField
                label="New PIN"
                ref={newPinRef}
                returnKeyType="next"
                disabled={busy}
                onSubmitEditing={() => confirmPinRef.current?.focus()}
                value={field.value}
                onChangeText={(next) => {
                  field.onChange(next);
                  clearErrors(['new_password', 'confirm_password']);
                }}
                error={fieldState.error?.message}
                required
                accentColor={accentColor}
                labelStyle={labelStyle}
                errorStyle={errorStyle}
              />
            )}
          />
          <Controller
            control={control}
            name="confirm_password"
            render={({ field, fieldState }) => (
              <PinField
                label="Confirm PIN"
                ref={confirmPinRef}
                disabled={busy}
                onSubmitEditing={onPrimary}
                value={field.value}
                onChangeText={(next) => {
                  field.onChange(next);
                  clearErrors('confirm_password');
                }}
                error={fieldState.error?.message}
                required
                accentColor={accentColor}
                labelStyle={labelStyle}
                errorStyle={errorStyle}
              />
            )}
          />
        </View>
      )}

      {formState.errors.root?.message ? (
        <Text style={[styles.error, errorStyle]}>{formState.errors.root.message}</Text>
      ) : null}
      {success ? <Text style={[styles.success, successStyle]}>{success}</Text> : null}

      <ActionButtonRow gap={spacing.sm}>
        {(onCancel || step === 2) ? (
          renderCancelButton ? (
            renderCancelButton({ disabled: busy, onPress: onSecondary, label: secondaryLabel })
          ) : (
            <AppButton
              label={secondaryLabel}
              variant="secondary"
              disabled={busy}
              onPress={onSecondary}
              labelStyle={buttonLabelStyle}
            />
          )
        ) : null}
        {renderSubmitButton ? (
          renderSubmitButton({
            loading: busy,
            disabled: busy,
            onPress: onPrimary,
            label: primaryLabel,
          })
        ) : (
          <AppButton
            label={primaryLabel}
            loading={busy}
            disabled={busy}
            onPress={onPrimary}
            labelStyle={buttonLabelStyle}
          />
        )}
      </ActionButtonRow>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md, width: '100%' },
  fields: { gap: spacing.md, width: '100%' },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  success: { color: colors.success, fontSize: 14, lineHeight: 20, fontWeight: '700' },
});
