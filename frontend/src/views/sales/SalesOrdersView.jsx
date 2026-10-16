import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesOrdersView(props) {
  return <SalesView {...props} initialTab="orders" />;
}
