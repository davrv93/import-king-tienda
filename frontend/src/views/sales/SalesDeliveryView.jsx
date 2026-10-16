import * as Shared from '../../core/shared.jsx';
import { DeliveryView } from '../OperationalViews.jsx';

const { React } = Shared;

export function SalesDeliveryView(props) {
  return <DeliveryView {...props} />;
}
