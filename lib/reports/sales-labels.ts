// Labels shared by the Sales report screen and its Excel file. Pure: safe on server and client.

export const KIND_LABEL: Record<string, string> = {
  intra_state: 'In state (CGST + SGST)',
  inter_state: 'Out of state (IGST)',
  untaxed: 'No GST',
  walkin: 'Walk-in',
}

/** Articles without a division in the master show as "Other". */
export const divisionLabel = (d: string) => d || 'Other'
