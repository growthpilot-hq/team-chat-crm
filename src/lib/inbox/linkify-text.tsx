import Linkify from 'linkify-react';

interface LinkifyTextProps {
  text: string;
  className?: string;
}

/** Render message text with safe, clickable HTTP(S) and www links. */
export function LinkifyText({ text, className }: LinkifyTextProps) {
  return (
    <Linkify
      as="span"
      className={className}
      options={{
        defaultProtocol: 'https',
        target: '_blank',
        rel: 'noopener noreferrer nofollow',
        className: 'text-chat-link underline underline-offset-2 hover:opacity-80',
        validate: {
          url: (url) => /^https?:\/\//i.test(url) || /^www\./i.test(url),
        },
      }}
    >
      {text}
    </Linkify>
  );
}
