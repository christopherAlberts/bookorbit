import { fetchCompletedWidget } from '../api/dashboard-widget.api'
import { useWidgetData } from './useWidgetData'

export function useCompletedCountWidget() {
  return useWidgetData(fetchCompletedWidget)
}
