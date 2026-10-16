import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesSubscriptionsView(props) {
  return <SalesView {...props} initialTab="promotions" />;
}
