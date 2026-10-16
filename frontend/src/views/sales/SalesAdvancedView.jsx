import * as Shared from '../../core/shared.jsx';
import { SalesView } from '../SalesView.jsx';

const { React } = Shared;

export function SalesAdvancedView(props) {
  return <SalesView {...props} initialTab="dashboard" />;
}
