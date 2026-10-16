import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesPricelistsView(props) {
  return <SalesView {...props} initialTab="pricelists" />;
}
