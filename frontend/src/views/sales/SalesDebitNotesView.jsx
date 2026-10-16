import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesDebitNotesView(props) {
  return <SalesView {...props} initialTab="debit_notes" />;
}
