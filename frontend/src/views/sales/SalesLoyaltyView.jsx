import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesLoyaltyView(props) {
  return <SalesView {...props} initialTab="promotions" />;
}
