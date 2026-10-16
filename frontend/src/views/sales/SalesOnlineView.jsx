import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesOnlineView(props) {
  return <SalesView {...props} initialTab="quotes" />;
}
