import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesInvoicingView(props) {
  return <SalesView {...props} initialTab="invoicing" />;
}
