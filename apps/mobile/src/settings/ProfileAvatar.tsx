import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { createGithubStyleAvatarSVG } from '../../../web/shared/lib/generated-avatar';
import type { MobileSession } from '../session/types';
import { useMobileTheme } from '../theme/mobile-theme';

function avatarSource(session: MobileSession, value: string) {
  if (value.startsWith('file:file_')) {
    return session.origin + '/api/v1/users/' + encodeURIComponent(session.user.publicID) + '/avatar?file=' + encodeURIComponent(value.slice(5));
  }
  try {
    const url = new URL(value, session.origin);
    return value && (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : undefined;
  } catch { return undefined; }
}

export function ProfileAvatar({ session, value = session.user.avatarURL, preview, size = 58, rounded = false }: {
  session: MobileSession; value?: string; preview?: string; size?: number; rounded?: boolean;
}) {
  const { colors } = useMobileTheme();
  const [failed, setFailed] = useState('');
  const { user } = session;
  const reference = (value || '').trim();
  const variant = /^generated:github:(\d+)$/.exec(reference)?.[1];
  const seed = user.publicID?.trim() || user.username?.trim() || user.displayName?.trim() || 'deeix-chat-user';
  const uri = preview || avatarSource(session, reference);
  const initial = Array.from(user.displayName?.trim() || user.username?.trim() || '?')[0]?.toLocaleUpperCase();
  const xml = !preview && variant
    ? createGithubStyleAvatarSVG(seed, Number(variant)).replace(/hsl\((\d+) (\d+%) (\d+%)\)/g, 'hsl($1, $2, $3)')
    : '';
  return <View style={{
    width: size, height: size, borderRadius: rounded ? size / 2 : 12, overflow: 'hidden',
    backgroundColor: rounded ? colors.foreground : colors.bubble, alignItems: 'center', justifyContent: 'center',
  }}>
    {xml ? <SvgXml xml={xml} width={size} height={size} /> : <>
      <Text style={{ fontSize: Math.round(size * .4), fontWeight: '600', color: rounded ? colors.inverse : colors.foreground }} accessibilityElementsHidden>
        {initial}
      </Text>
      {uri && failed !== uri && <Image source={{ uri }} onError={() => setFailed(uri)} accessible={false} style={{ width: size, height: size, position: 'absolute' }} />}
    </>}
  </View>;
}
