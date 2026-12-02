import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { createGithubStyleAvatarSVG } from '../../../web/shared/lib/generated-avatar';
import type { MobileSession } from '../session/types';
import { useMobileTheme } from '../theme/mobile-theme';

type AvatarIdentity = Partial<Pick<MobileSession['user'], 'publicID' | 'username' | 'displayName' | 'avatarURL'>>;

function avatarSource(origin: string, publicID: string | undefined, value: string) {
  if (value.startsWith('file:file_')) {
    return publicID ? origin + '/api/v1/users/' + encodeURIComponent(publicID) + '/avatar?file=' + encodeURIComponent(value.slice(5)) : undefined;
  }
  try {
    const url = new URL(value, origin);
    return value && (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : undefined;
  } catch { return undefined; }
}

export function ProfileAvatar({ session, ...props }: {
  session: MobileSession; value?: string; preview?: string; size?: number; rounded?: boolean;
}) {
  return <AccountAvatar origin={session.origin} user={session.user} {...props} />;
}

export function AccountAvatar({ origin, user, value = user.avatarURL, preview, size = 58, rounded = false }: {
  origin: string; user: AvatarIdentity; value?: string; preview?: string; size?: number; rounded?: boolean;
}) {
  const { colors } = useMobileTheme();
  const [failed, setFailed] = useState('');
  const reference = (value || '').trim();
  const variant = /^generated:github:(\d+)$/.exec(reference)?.[1];
  const seed = user.publicID?.trim() || user.username?.trim() || user.displayName?.trim() || 'deeix-chat-user';
  const uri = preview || avatarSource(origin, user.publicID, reference);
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
