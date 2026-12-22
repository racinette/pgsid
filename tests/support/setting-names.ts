import { settingFields } from '../../src/codegen/shared/settings.js'

/** Any setting's name, as a reason that waits on settings writes it. */
export const anySettingName = new RegExp(
  `\\b(?:${settingFields.map(({ name }) => name).join('|')})\\b`,
  'u',
)
