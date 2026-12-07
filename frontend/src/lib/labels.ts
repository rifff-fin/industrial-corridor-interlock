import type { Direction, Mode, VehicleType } from '../api/types';

export const DIR_SHORT: Record<Direction, string> = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };

export const TYPE_SHORT: Record<VehicleType, string> = {
  EMERGENCY: 'ERV',
  TRUCK: 'TRK',
  FORKLIFT: 'FLT',
  EMPLOYEE_VEHICLE: 'EMP',
};

export const TYPE_LABEL: Record<VehicleType, string> = {
  EMERGENCY: 'Emergency vehicle',
  TRUCK: 'Truck',
  FORKLIFT: 'Forklift / AGV',
  EMPLOYEE_VEHICLE: 'Employee vehicle',
};

/** How loudly a mode should be shown. Normal operation is not coloured at all. */
export const MODE_SEVERITY: Record<Mode, 'normal' | 'notice' | 'warn' | 'alarm'> = {
  AUTOMATIC: 'normal',
  MANUAL: 'notice',
  EMERGENCY: 'alarm',
  DEGRADED: 'warn',
  FAIL_SAFE: 'alarm',
};
