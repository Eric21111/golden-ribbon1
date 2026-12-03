import { SettingRow } from './StepOneLayout';

/**
 * Explicit product flag — BBQ, Tocino, Cheesesticks, drinks, etc. A real, saved setting (unlike the
 * preview-only ones). The label reads "Keep Unsold Stock at Branch"; ON is exactly is_non_returnable = true
 * (OFF by default). Meant to sit inside a SettingsCard.
 */
export function NonReturnableField({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingRow
      label="Keep Unsold Stock at Branch"
      description="Keep unsold stock at the branch instead of returning it."
      value={value}
      onValueChange={onChange}
      info={{
        title: 'Keep Unsold Stock at Branch',
        body:
          'On: Unsold stock stays at the branch for the next day. It cannot be returned to the Main Branch, and can be used for local purchases.\n\nOff: Unsold stock can be returned. Existing products may have different closing settings.',
      }}
    />
  );
}
