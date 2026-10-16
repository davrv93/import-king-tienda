import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesCreditNotesView(props) {
  return <SalesView {...props} initialTab="credit_notes" />;
}
