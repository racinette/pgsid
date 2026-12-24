// The evaluator's forms of a container, which it keeps beside its parts so that each is made once.

/** The forms made of a value, by what made them. */
export type HeldForms = Map<unknown, { readonly under: unknown; readonly form: unknown }>

/**
 * The evaluator's form of a value, made once for each maker and kept with what it was made under. One the
 * maker does not keep is made again.
 */
export function heldForm<Form>(
  held: { forms: HeldForms | undefined },
  maker: unknown,
  under: unknown,
  make: () => { readonly form: Form; readonly kept: boolean },
): Form {
  const before = held.forms?.get(maker)
  if (before && before.under === under) return before.form as Form
  const { form, kept } = make()
  if (kept) (held.forms ??= new Map()).set(maker, { under, form })
  return form
}
