import {
  AlertTriangle, Archive, ArrowLeft, ArrowRight, Bell, Bookmark, Bot, Calendar, Check, ChevronDown, ChevronLeft,
  ChevronRight, ChevronUp, Clipboard, Clock, Cloud, Code, Copy, Database, Download, Edit, ExternalLink, Eye, EyeOff,
  File, FileText, Filter, Flag, Folder, GitBranch, Globe, Heart, HelpCircle, History, Home, Image, Info, Key, Link,
  List, Loader2, Lock, Mail, MessageSquare, Minus, Moon, MoreHorizontal, Music, Pause, Pencil, Pin, Play, Plus,
  Puzzle, RefreshCw, Save, Search, Send, Settings, Share2, Shield, Sparkles, Star, Sun, Tag, Terminal, Timer, Trash2,
  Upload, User, Users, Wand2, X, Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * Icons by name, a curated set of the app's icon library (lucide). Plugins that
 * need others can bundle `lucide-react` themselves.
 */
export const ICONS: Readonly<Record<string, LucideIcon>> = Object.freeze({
  AlertTriangle, Archive, ArrowLeft, ArrowRight, Bell, Bookmark, Bot, Calendar, Check, ChevronDown, ChevronLeft,
  ChevronRight, ChevronUp, Clipboard, Clock, Cloud, Code, Copy, Database, Download, Edit, ExternalLink, Eye, EyeOff,
  File, FileText, Filter, Flag, Folder, GitBranch, Globe, Heart, HelpCircle, History, Home, Image, Info, Key, Link,
  List, Loader2, Lock, Mail, MessageSquare, Minus, Moon, MoreHorizontal, Music, Pause, Pencil, Pin, Play, Plus,
  Puzzle, RefreshCw, Save, Search, Send, Settings, Share2, Shield, Sparkles, Star, Sun, Tag, Terminal, Timer, Trash2,
  Upload, User, Users, Wand2, X, Zap,
});

export const ICON_NAMES: readonly string[] = Object.freeze(Object.keys(ICONS));
