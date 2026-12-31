import { ActionSheetIOS, Alert, Platform } from 'react-native';
import type { MessageKey } from '@touch/i18n';
import type { PhotoSource } from '../staff/photo';

/** The photo's action sheet: camera, library and, with a photo, remove. */
export function choosePhotoAction(
  t: (key: MessageKey) => string,
  hasPhoto: boolean,
): Promise<PhotoSource | 'remove' | null> {
  return new Promise((resolve) => {
    if (Platform.OS === 'ios') {
      const options = [t('profile.photoTake'), t('profile.photoChoose')];
      if (hasPhoto) options.push(t('profile.photoRemove'));
      options.push(t('common.cancel'));
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: t('profile.photoSourceTitle'),
          options,
          cancelButtonIndex: options.length - 1,
          destructiveButtonIndex: hasPhoto ? 2 : undefined,
        },
        (i) =>
          resolve(i === 0 ? 'camera' : i === 1 ? 'library' : hasPhoto && i === 2 ? 'remove' : null),
      );
      return;
    }
    Alert.alert(
      t('profile.photoSourceTitle'),
      undefined,
      [
        { text: t('profile.photoTake'), onPress: () => resolve('camera') },
        { text: t('profile.photoChoose'), onPress: () => resolve('library') },
        ...(hasPhoto
          ? [
              {
                text: t('profile.photoRemove'),
                style: 'destructive' as const,
                onPress: () => resolve('remove' as const),
              },
            ]
          : []),
        { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(null) },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
}
