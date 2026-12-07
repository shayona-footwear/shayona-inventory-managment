import { redirect } from 'next/navigation'

// No Picker screen any more (owner, 7 Dec 2026): pickers pick from the printed order and the biller
// names them on the bill. Old links go to Orders (admins: the hub; pickers: their Home).
export default function PickerPage() {
  redirect('/orders')
}
