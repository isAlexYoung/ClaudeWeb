import { Puzzle } from 'lucide-react';

import PluginIcon from '@/modules/plugins/PluginIcon';
import { pluginCanReadChat } from '@/modules/plugins/contributions/chatAccess';
import { usePluginActions } from '@/modules/plugins/contributions/usePluginContributions';

type Props = {
  messageId: string;
  role: 'user' | 'assistant';
  /** Passed to plugins only when they hold `chat:read`. */
  text: string;
  buttonClassName?: string;
};

/** Buttons plugins add to a message's action row (`message.action`). */
export default function PluginMessageActions({ messageId, role, text, buttonClassName }: Props) {
  const actions = usePluginActions('message.action');
  if (actions.length === 0) return null;
  return (
    <>
      {actions.map((action) => (
        <button
          key={`${action.plugin.name}:${action.id}`}
          type="button"
          title={action.label}
          aria-label={action.label}
          data-cw-plugin-action={`${action.plugin.name}:${action.id}`}
          className={buttonClassName ?? 'inline-flex items-center rounded px-1 py-0.5 text-gray-400 transition-colors hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300'}
          onClick={() => action.run({
            messageId,
            role,
            ...(pluginCanReadChat(action.plugin) ? { text } : {}),
          })}
        >
          {action.icon
            ? <PluginIcon pluginName={action.plugin.name} iconFile={action.icon} className="h-3.5 w-3.5" />
            : <Puzzle className="h-3.5 w-3.5" />}
        </button>
      ))}
    </>
  );
}
