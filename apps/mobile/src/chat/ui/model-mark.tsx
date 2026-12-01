import { Sparkles } from 'lucide-react-native';
import { memo, useState } from 'react';
import { Image, View } from 'react-native';
import { SvgUri } from 'react-native-svg';
import { resolveHttpURL } from './chat-web-api';

export const ModelMark = memo(function ModelMark({ icon, origin, color, size = 18 }: { icon?: string; origin: string; color: string; size?: number }) {
  const uri = resolveHttpURL(origin, icon);
  const [failed, setFailed] = useState<string>();
  return <View pointerEvents="none" style={{ width: size, height: size, justifyContent: 'center', alignItems: 'center' }}>
    {uri && uri !== failed ? (
      /\.svg(?:[?#]|$)/i.test(uri)
        ? <SvgUri uri={uri} color={color} width={size} height={size} onError={() => setFailed(uri)} />
        : <Image source={{ uri }} style={{ width: size, height: size }} resizeMode="contain" onError={() => setFailed(uri)} />
    ) : <Sparkles size={size} color={color} strokeWidth={1.7} />}
  </View>;
});
