import {
  Audit01Icon,
  Delete02Icon,
  FileClockIcon,
  Key01Icon,
  Logout03Icon,
  PencilEdit02Icon,
  Sent02Icon,
  Structure01Icon,
  Undo02Icon,
  UserBlock01Icon,
  UserCheck01Icon,
  UserSwitchIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

const actionIcon = (icon: IconSvgElement) => (
  <HugeiconsIcon aria-hidden icon={icon} strokeWidth={1.8} />
);

export const rowActionIcons = {
  changeParent: actionIcon(Structure01Icon),
  delete: actionIcon(Delete02Icon),
  diagnose: actionIcon(Audit01Icon),
  disable: actionIcon(UserBlock01Icon),
  edit: actionIcon(PencilEdit02Icon),
  enable: actionIcon(UserCheck01Icon),
  impersonate: actionIcon(UserSwitchIcon),
  publish: actionIcon(Sent02Icon),
  readers: actionIcon(UserCheck01Icon),
  resetPassword: actionIcon(Key01Icon),
  revokeAll: actionIcon(Logout03Icon),
  viewLogs: actionIcon(FileClockIcon),
  withdraw: actionIcon(Undo02Icon),
};
