// Icônes de Clave : Reicon (reicon-react), en poids « Filled » par défaut.
// Les écrans importent leurs icônes d'ici, sous des noms stables, jamais de reicon-react
// directement : changer d'icône ou de poids se fait en un seul endroit.
import { createElement, forwardRef } from 'react'
import {
  AlertCircle as RAlertCircle,
  AlertTriangle as RAlertTriangle,
  ArrowLeft as RArrowLeft,
  ArrowRight as RArrowRight,
  ArrowUpRight as RArrowUpRight,
  BookOpen as RBookOpen,
  Calendar as RCalendar,
  Category as RCategory,
  Check as RCheck,
  ChevronDown as RChevronDown,
  ChevronRight as RChevronRight,
  Clock as RClock,
  CloseCircle as RCloseCircle,
  CloudDownload as RCloudDownload,
  Command as RCommand,
  Copy as RCopy,
  Download as RDownload,
  Edit as REdit,
  Envelope as REnvelope,
  Eye as REye,
  EyeOff as REyeOff,
  FaceScanSquare as RFaceScanSquare,
  FileDown as RFileDown,
  FileText as RFileText,
  Fingerprint as RFingerprint,
  Folder as RFolder,
  Globe as RGlobe,
  Hashtag as RHashtag,
  History as RHistory,
  InfoCircle as RInfoCircle,
  Key as RKey,
  Keyboard as RKeyboard,
  Lifebuoy as RLifebuoy,
  Link2 as RLink2,
  Lock as RLock,
  LockKeyhole as RLockKeyhole,
  Logout as RLogout,
  Laptop as RLaptop,
  Minus as RMinus,
  Monitor as RMonitor,
  Moon as RMoon,
  MoreH as RMoreH,
  NoteText as RNoteText,
  Pen as RPen,
  Plus as RPlus,
  Refresh as RRefresh,
  RotateLeft as RRotateLeft,
  Search as RSearch,
  Server as RServer,
  Settings as RSettings,
  Shield as RShield,
  ShieldAlert as RShieldAlert,
  ShieldCheck as RShieldCheck,
  Sliders as RSliders,
  Sparkles as RSparkles,
  Star as RStar,
  Sun as RSun,
  Tag as RTag,
  TickCircle as RTickCircle,
  Trash as RTrash,
  Unlock as RUnlock,
  Upload as RUpload,
  User as RUser,
  X as RX,
} from 'reicon-react'

function bold(Icon, name) {
  // strokeWidth (hérité de l'ancien jeu d'icônes) est ignoré : le poids Filled n'a pas de trait.
  const Bold = forwardRef(function Bold({ weight = 'Filled', strokeWidth: _ignored, size = 18, ...rest }, ref) {
    const label = rest['aria-label']
    return createElement(Icon, { ref, weight, size, 'aria-hidden': label ? undefined : true, focusable: 'false', ...rest })
  })
  Bold.displayName = name
  return Bold
}

export const AlertCircle = bold(RAlertCircle, 'AlertCircle')
export const AlertTriangle = bold(RAlertTriangle, 'AlertTriangle')
export const ArrowLeft = bold(RArrowLeft, 'ArrowLeft')
export const ArrowRight = bold(RArrowRight, 'ArrowRight')
export const BookOpen = bold(RBookOpen, 'BookOpen')
export const CalendarClock = bold(RCalendar, 'CalendarClock')
export const Check = bold(RCheck, 'Check')
export const CheckCircle2 = bold(RTickCircle, 'CheckCircle2')
export const ChevronDown = bold(RChevronDown, 'ChevronDown')
export const Clock3 = bold(RClock, 'Clock3')
export const CloudDownload = bold(RCloudDownload, 'CloudDownload')
export const Copy = bold(RCopy, 'Copy')
export const Download = bold(RDownload, 'Download')
export const Edit3 = bold(REdit, 'Edit3')
export const Ellipsis = bold(RMoreH, 'Ellipsis')
export const Envelope = bold(REnvelope, 'Envelope')
export const ExternalLink = bold(RArrowUpRight, 'ExternalLink')
export const Eye = bold(REye, 'Eye')
export const EyeOff = bold(REyeOff, 'EyeOff')
export const FileDown = bold(RFileDown, 'FileDown')
export const FileText = bold(RFileText, 'FileText')
export const Fingerprint = bold(RFingerprint, 'Fingerprint')
export const FolderKey = bold(RFolder, 'FolderKey')
export const Globe = bold(RGlobe, 'Globe')
export const Globe2 = bold(RGlobe, 'Globe2')
export const Hash = bold(RHashtag, 'Hash')
export const History = bold(RHistory, 'History')
export const Info = bold(RInfoCircle, 'Info')
export const KeyRound = bold(RKey, 'KeyRound')
export const Keyboard = bold(RKeyboard, 'Keyboard')
export const LifeBuoy = bold(RLifebuoy, 'LifeBuoy')
export const Laptop = bold(RLaptop, 'Laptop')
export const Link2 = bold(RLink2, 'Link2')
export const Lock = bold(RLock, 'Lock')
export const LockKeyhole = bold(RLockKeyhole, 'LockKeyhole')
export const LogOut = bold(RLogout, 'LogOut')
export const Minus = bold(RMinus, 'Minus')
export const MonitorCog = bold(RMonitor, 'MonitorCog')
export const Moon = bold(RMoon, 'Moon')
export const NotebookText = bold(RNoteText, 'NotebookText')
export const Pencil = bold(RPen, 'Pencil')
export const Plus = bold(RPlus, 'Plus')
export const RefreshCw = bold(RRefresh, 'RefreshCw')
export const RotateCcw = bold(RRotateLeft, 'RotateCcw')
export const ScanFace = bold(RFaceScanSquare, 'ScanFace')
export const Search = bold(RSearch, 'Search')
export const Server = bold(RServer, 'Server')
export const Settings = bold(RSettings, 'Settings')
export const Shield = bold(RShield, 'Shield')
export const ShieldAlert = bold(RShieldAlert, 'ShieldAlert')
export const ShieldCheck = bold(RShieldCheck, 'ShieldCheck')
export const ShieldQuestion = bold(RShield, 'ShieldQuestion')
export const SlidersHorizontal = bold(RSliders, 'SlidersHorizontal')
export const Sparkles = bold(RSparkles, 'Sparkles')
export const Star = bold(RStar, 'Star')
export const Sun = bold(RSun, 'Sun')
export const Trash2 = bold(RTrash, 'Trash2')
export const Upload = bold(RUpload, 'Upload')
export const UserRound = bold(RUser, 'UserRound')
export const X = bold(RX, 'X')
export const XCircle = bold(RCloseCircle, 'XCircle')
export const ChevronRight = bold(RChevronRight, 'ChevronRight')
export const Tag = bold(RTag, 'Tag')
export const Category = bold(RCategory, 'Category')
export const Command = bold(RCommand, 'Command')
export const Unlock = bold(RUnlock, 'Unlock')
export const ArrowUpRight = bold(RArrowUpRight, 'ArrowUpRight')
