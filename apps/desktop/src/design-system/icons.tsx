import { CheckIcon, MinusIcon, PlusIcon, XIcon } from '@phosphor-icons/react';
import type { IconProps } from '@solar-icons/react';
import {
  AddFolder,
  AltArrowDown,
  AltArrowRight,
  Bolt,
  BranchingPathsUp,
  Checklist,
  ClockCircle,
  Code,
  Copy,
  DangerCircle,
  File,
  FileCorrupted,
  Global,
  Keyboard,
  Link,
  Lock,
  LockUnlocked,
  Magnifer,
  Maximize,
  Play,
  QuestionCircle,
  Refresh,
  Routing,
  Safe2,
  Settings,
  ShieldCheck,
  Snowflake,
  Star,
} from '@solar-icons/react';
import type { ComponentType } from 'react';

// Relay's icon set (CLAUDE.md — UI conventions). Iconographic glyphs come from
// Solar, solid (Bold) by default. The bare +, ×, −, ✓ have no bare Solar
// equivalent (Solar only offers circle/square-enclosed versions), so they stay
// as Phosphor glyphs. Import every icon from here, never the libraries directly.
export { CheckIcon, MinusIcon, PlusIcon, XIcon };

/** Wrap a Solar icon with a default weight; call-site props still override it. */
function styled(Icon: ComponentType<IconProps>, weight: IconProps['weight']) {
  return function SolarIcon(props: IconProps) {
    return <Icon weight={weight} {...props} />;
  };
}

const solid = (Icon: ComponentType<IconProps>) => styled(Icon, 'Bold');
// Chevrons are the one place design requires outline over solid: a filled caret
// reads as a triangle/play glyph, not a disclosure arrow.
const line = (Icon: ComponentType<IconProps>) => styled(Icon, 'Linear');

export const CaretDownIcon = line(AltArrowDown);
export const CaretRightIcon = line(AltArrowRight);

export const ArrowsOutSimpleIcon = solid(Maximize);
export const BracketsCurlyIcon = solid(Code);
export const ClockIcon = solid(ClockCircle);
export const CopyIcon = solid(Copy);
export const FileIcon = solid(File);
export const FileMissingIcon = solid(FileCorrupted);
export const FlowArrowIcon = solid(Routing);
export const FolderPlusIcon = solid(AddFolder);
export const GearIcon = solid(Settings);
export const GitBranchIcon = solid(BranchingPathsUp);
export const GlobeIcon = solid(Global);
export const KeyboardIcon = solid(Keyboard);
export const LinkSimpleIcon = solid(Link);
export const ListChecksIcon = solid(Checklist);
export const LockSimpleIcon = solid(Lock);
export const LockOpenIcon = solid(LockUnlocked);
export const MagnifyingGlassIcon = solid(Magnifer);
export const PlayIcon = solid(Play);
export const QuestionCircleIcon = solid(QuestionCircle);
export const RefreshIcon = solid(Refresh);
export const ShieldCheckIcon = solid(ShieldCheck);
export const SnowflakeIcon = solid(Snowflake);
export const StarIcon = solid(Star);
export const VaultIcon = solid(Safe2);
export const WarningCircleIcon = solid(DangerCircle);
export const WebhookIcon = solid(Bolt);
