import Ionicons, { type IoniconsIconName } from '@react-native-vector-icons/ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, usePathname } from 'expo-router';
import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuth } from '@/features/auth/AuthProvider';
import { isMainBranchManager } from '@/features/auth/roles';

import { ManagerSignOutButton } from './ManagerSignOutButton';
import { managerColors, managerGradients } from './theme';

const logoSource = require('../../../assets/Golden_Ribbons_Logo-removebg-preview.png');

type SidebarItem = {
  label: string;
  href: string;
  icon: IoniconsIconName;
  selectedIcon: IoniconsIconName;
  /** Sub-actions revealed by expanding this item — the row still navigates on press. */
  children?: SidebarItem[];
  /** A heading that only opens and closes its sub-items (there is no screen behind it): the whole row toggles. */
  toggleOnly?: boolean;
};

type SidebarGroup = {
  title: string;
  items: SidebarItem[];
};

function getGroups(isMain: boolean): SidebarGroup[] {
  return [
    {
      // Mirrors the bottom tab bar's route set per manager sub-role (RoleNavigation.tsx's
      // mainManagerMenu / sellingManagerMenu) plus whatever doesn't fit on the tab bar.
      title: 'MENU',
      items: isMain
        ? [
            { label: 'Home', href: '/manager/dashboard', icon: 'home-outline', selectedIcon: 'home' },
            {
              label: 'Products',
              href: '/manager/products',
              icon: 'fast-food-outline',
              selectedIcon: 'fast-food',
              children: [
                { label: 'Archived Products', href: '/manager/products/archived', icon: 'archive-outline', selectedIcon: 'archive' },
              ],
            },
            {
              label: 'Branches',
              href: '/manager/branches',
              icon: 'git-branch-outline',
              selectedIcon: 'git-branch',
              children: [
                { label: 'Branch Catalogs', href: '/manager/catalog', icon: 'pricetags-outline', selectedIcon: 'pricetags' },
              ],
            },
            {
              label: 'Inventory',
              href: '/manager/inventory',
              icon: 'cube-outline',
              selectedIcon: 'cube',
              children: [
                { label: 'Send Stock', href: '/manager/transfers/create', icon: 'paper-plane-outline', selectedIcon: 'paper-plane' },
                { label: 'Opening Stock', href: '/manager/inventory/setup', icon: 'clipboard-outline', selectedIcon: 'clipboard-outline' },
              ],
            },
            {
              label: 'Transfers',
              href: '/manager/transfers',
              icon: 'swap-horizontal-outline',
              selectedIcon: 'swap-horizontal',
              children: [
                {
                  label: 'Transfer Discrepancies',
                  href: '/manager/reports/transfer-discrepancies',
                  icon: 'alert-circle-outline',
                  selectedIcon: 'alert-circle',
                },
              ],
            },
            {
              label: 'Returns',
              href: '/manager/returns',
              icon: 'return-up-back-outline',
              selectedIcon: 'return-up-back',
              children: [
                {
                  label: 'Return Discrepancies',
                  href: '/manager/reports/return-discrepancies',
                  icon: 'alert-circle-outline',
                  selectedIcon: 'alert-circle',
                },
              ],
            },
            {
              label: 'Reports',
              // not a screen: it only opens the list below
              href: '/manager/reports',
              icon: 'stats-chart-outline',
              selectedIcon: 'stats-chart',
              toggleOnly: true,
              children: [
                { label: 'Shift Remittances', href: '/manager/reports/shift-remittances', icon: 'cash-outline', selectedIcon: 'cash' },
                { label: 'Waste History', href: '/manager/reports/waste-history', icon: 'leaf-outline', selectedIcon: 'leaf' },
                { label: 'Stock Corrections', href: '/manager/reports/stock-count-changes', icon: 'swap-vertical-outline', selectedIcon: 'swap-vertical' },
                { label: 'Void Logs', href: '/manager/reports/void-logs', icon: 'create-outline', selectedIcon: 'create' },
              ],
            },
          ]
        : [
            { label: 'Home', href: '/manager/dashboard', icon: 'home-outline', selectedIcon: 'home' },
            { label: 'Inventory', href: '/manager/inventory', icon: 'cube-outline', selectedIcon: 'cube' },
            { label: 'Incoming', href: '/manager/incoming', icon: 'download-outline', selectedIcon: 'download' },
            { label: 'Returns', href: '/manager/returns', icon: 'return-up-back-outline', selectedIcon: 'return-up-back' },
          ],
    },
    {
      title: 'ACCOUNT',
      items: [
        {
          label: 'Account',
          href: '/manager/profile',
          icon: 'person-circle-outline',
          selectedIcon: 'person-circle',
        },
      ],
    },
  ];
}

function getOwnerGroups(): SidebarGroup[] {
  return [
    {
      // Owner has no bottom-tab equivalent for Reports' sub-screens, Inventory Summary,
      // or Data Archive — the sidebar is the one place every existing route is reachable.
      title: 'MENU',
      items: [
        { label: 'Home', href: '/owner/dashboard', icon: 'home-outline', selectedIcon: 'home' },
        {
          label: 'Reports',
          href: '/owner/reports',
          icon: 'stats-chart-outline',
          selectedIcon: 'stats-chart',
          children: [
            { label: 'Sales Overview', href: '/owner/reports/sales-overview', icon: 'bar-chart-outline', selectedIcon: 'bar-chart' },
            { label: 'Product Sales', href: '/owner/reports/product-sales', icon: 'pricetag-outline', selectedIcon: 'pricetag' },
            { label: 'Shift Remittances', href: '/owner/reports/shift-remittances', icon: 'cash-outline', selectedIcon: 'cash' },
            { label: 'Inventory Reconciliation', href: '/owner/reports/inventory-reconciliation', icon: 'checkmark-done-outline', selectedIcon: 'checkmark-done' },
            { label: 'Transfer & Return Discrepancies', href: '/owner/reports/discrepancies', icon: 'alert-circle-outline', selectedIcon: 'alert-circle' },
            { label: 'Waste History', href: '/owner/reports/waste-history', icon: 'leaf-outline', selectedIcon: 'leaf' },
            { label: 'Stock Corrections', href: '/owner/reports/stock-count-changes', icon: 'swap-vertical-outline', selectedIcon: 'swap-vertical' },
            { label: 'Void Logs', href: '/owner/reports/void-logs', icon: 'create-outline', selectedIcon: 'create' },
            { label: 'Branch Operations', href: '/owner/reports/branch-performance', icon: 'git-branch-outline', selectedIcon: 'git-branch' },
          ],
        },
        { label: 'Employees', href: '/owner/employees', icon: 'people-outline', selectedIcon: 'people' },
        { label: 'Branches', href: '/owner/branches', icon: 'git-branch-outline', selectedIcon: 'git-branch' },
        { label: 'Inventory Summary', href: '/owner/inventory-by-branch', icon: 'cube-outline', selectedIcon: 'cube' },
        { label: 'Data Archive', href: '/owner/data-archive', icon: 'archive-outline', selectedIcon: 'archive' },
      ],
    },
    {
      title: 'ACCOUNT',
      items: [
        {
          label: 'Account',
          href: '/owner/profile',
          icon: 'person-circle-outline',
          selectedIcon: 'person-circle',
        },
      ],
    },
  ];
}

interface ManagerSidebarProps {
  onClose: () => void;
  onNavigate: () => void;
  /** Defaults to 'manager' — pass 'owner' to render the Owner route set instead. */
  role?: 'manager' | 'owner';
}

export function ManagerSidebar({ onClose, onNavigate, role = 'manager' }: ManagerSidebarProps) {
  const { profile } = useAuth();
  const pathname = usePathname().replace(/\/$/, '');
  const groups = role === 'owner' ? getOwnerGroups() : getGroups(isMainBranchManager(profile));
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const go = (href: string) => {
    router.push(href as never);
    onNavigate();
  };

  const isChildActive = (item: SidebarItem) => item.children?.some((child) => child.href === pathname) ?? false;
  const isExpanded = (item: SidebarItem) => toggled[item.href] ?? isChildActive(item);
  const toggleExpanded = (item: SidebarItem) =>
    setToggled((current) => ({ ...current, [item.href]: !isExpanded(item) }));

  return (
    <View style={styles.container}>
      <LinearGradient
        colors={managerGradients.hero}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.header}
      >
        <SafeAreaView edges={['top']} style={styles.headerRow}>
          <View style={styles.identity}>
            <Image source={logoSource} resizeMode="contain" style={styles.brandLogo} />
            <Text style={styles.brandName} numberOfLines={1}>
              Golden Ribbons
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close menu"
            hitSlop={12}
            onPress={onClose}
            style={styles.closeButton}
          >
            <Ionicons name="chevron-back" size={24} color="#FFFFFF" />
          </Pressable>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {groups.map((group) => (
          <View key={group.title} style={styles.group}>
            <Text style={styles.groupTitle}>{group.title}</Text>
            {group.items.map((item) => {
              const selected = !item.toggleOnly && item.href === pathname;
              const hasChildren = Boolean(item.children?.length);
              const expanded = hasChildren && isExpanded(item);
              return (
                <View key={item.href}>
                  <View style={[styles.item, selected && styles.itemSelected]}>
                    {selected ? <View style={styles.activeBar} /> : null}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => (item.toggleOnly ? toggleExpanded(item) : go(item.href))}
                      style={({ pressed }) => [styles.itemMain, pressed && styles.itemPressed]}
                    >
                      <Ionicons
                        name={selected ? item.selectedIcon : item.icon}
                        size={20}
                        color={selected ? managerColors.royalBlue : managerColors.subtext}
                      />
                      <Text style={[styles.itemLabel, selected && styles.itemLabelSelected]} numberOfLines={1}>
                        {item.label}
                      </Text>
                    </Pressable>
                    {hasChildren ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={expanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
                        hitSlop={10}
                        onPress={() => toggleExpanded(item)}
                        style={({ pressed }) => [styles.expandButton, pressed && styles.itemPressed]}
                      >
                        <Ionicons
                          name={expanded ? 'chevron-up' : 'chevron-down'}
                          size={16}
                          color={managerColors.subtext}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                  {expanded
                    ? item.children!.map((child) => {
                        const childSelected = child.href === pathname;
                        return (
                          <Pressable
                            key={child.href}
                            accessibilityRole="button"
                            accessibilityState={{ selected: childSelected }}
                            onPress={() => go(child.href)}
                            style={({ pressed }) => [
                              styles.childItem,
                              childSelected && styles.itemSelected,
                              pressed && styles.itemPressed,
                            ]}
                          >
                            {childSelected ? <View style={styles.activeBar} /> : null}
                            <Ionicons
                              name={childSelected ? child.selectedIcon : child.icon}
                              size={17}
                              color={childSelected ? managerColors.royalBlue : managerColors.subtext}
                            />
                            <Text
                              style={[styles.childLabel, childSelected && styles.itemLabelSelected]}
                              numberOfLines={1}
                            >
                              {child.label}
                            </Text>
                          </Pressable>
                        );
                      })
                    : null}
                </View>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <SafeAreaView edges={['bottom']} style={styles.footer}>
        <ManagerSignOutButton />
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
  header: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 20, borderTopRightRadius: 24 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  closeButton: { padding: 4 },
  identity: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  brandLogo: { width: 36, height: 36 },
  brandName: { flexShrink: 1, color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 17 },
  list: { flex: 1 },
  listContent: { paddingVertical: 12 },
  group: { marginBottom: 18 },
  groupTitle: {
    color: managerColors.subtext,
    fontFamily: 'Inter_600SemiBold',
    fontSize: 11,
    letterSpacing: 0.8,
    paddingHorizontal: 20,
    marginBottom: 6,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    minHeight: 48,
  },
  itemMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minWidth: 0,
    paddingVertical: 12,
  },
  expandButton: { padding: 10, marginLeft: 4 },
  childItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 40,
    paddingRight: 20,
    paddingVertical: 10,
    minHeight: 42,
  },
  childLabel: { flex: 1, color: managerColors.ink, fontFamily: 'Inter_500Medium', fontSize: 14 },
  itemSelected: { backgroundColor: '#EAF0FB' },
  itemPressed: { opacity: 0.7 },
  activeBar: {
    position: 'absolute',
    left: 0,
    top: 6,
    bottom: 6,
    width: 3,
    borderRadius: 2,
    backgroundColor: managerColors.gold,
  },
  itemLabel: { flex: 1, color: managerColors.ink, fontFamily: 'Inter_500Medium', fontSize: 15 },
  itemLabelSelected: { color: managerColors.royalBlue, fontFamily: 'Inter_600SemiBold' },
  footer: {
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
  },
});
