import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { GlobalAlertModal } from '@/components/GlobalAlertModal';
import { ToastHost } from '@/components/ToastHost';
import { AuthProvider } from '@/features/auth/AuthProvider';
import { NotificationsBridge } from '@/features/notifications/NotificationsBridge';
import { queryClient } from '@/lib/queryClient';

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <StatusBar style="dark" />
            <Stack screenOptions={{ contentStyle: { backgroundColor: '#FFFFFF' }, animation: 'default' }}>
              <Stack.Screen name="index" options={{ headerShown: false }} />
              <Stack.Screen
                name="(auth)"
                options={{ headerShown: false, contentStyle: { backgroundColor: '#0A1224' } }}
              />
              <Stack.Screen name="(owner)" options={{ headerShown: false }} />
              <Stack.Screen name="(manager)" options={{ headerShown: false }} />
              <Stack.Screen name="(cashier)" options={{ headerShown: false }} />
            </Stack>
            <GlobalAlertModal />
            <ToastHost />
            <NotificationsBridge />
          </AuthProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
