// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./utils/Test.sol";
import {Fixtures} from "./utils/Fixtures.sol";
import {MockTeleporterMessenger} from "../contracts/icm/MockTeleporterMessenger.sol";
import {IndexBroadcaster} from "../contracts/icm/IndexBroadcaster.sol";
import {IndexMirror} from "../contracts/icm/IndexMirror.sol";
import {SettlementTokenHome} from "../contracts/icm/SettlementTokenHome.sol";
import {SettlementTokenRemote} from "../contracts/icm/SettlementTokenRemote.sol";
import {IcmApp, IcmMessages} from "../contracts/icm/IcmApp.sol";
import {IndexFeed} from "../contracts/index/IndexFeed.sol";
import {MockUSDC} from "../contracts/mocks/MockUSDC.sol";
import {
    ITeleporterMessenger,
    ITeleporterReceiver,
    TeleporterFeeInfo,
    TeleporterMessageInput
} from "../contracts/interfaces/external/ITeleporterMessenger.sol";
import {IIndexSource, IndexFlags, IndexPoint} from "../contracts/interfaces/IComputePriceIndex.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

/// @dev Records the last message a messenger delivered; can be told to reject messages.
contract RecordingReceiver is ITeleporterReceiver {
    bytes32 public lastSource;
    address public lastSender;
    address public lastCaller;
    bytes public lastMessage;
    uint256 public calls;
    bool public rejecting;

    error ReceiverRejected();

    function setRejecting(bool rejecting_) external {
        rejecting = rejecting_;
    }

    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external
    {
        if (rejecting) revert ReceiverRejected();
        lastSource = sourceBlockchainID;
        lastSender = originSenderAddress;
        lastCaller = msg.sender;
        lastMessage = message;
        ++calls;
    }
}

/// @dev An ERC-20 that burns 1% of every transfer (to check the home bridge credits what actually arrived).
contract FeeOnTransferToken is ERC20 {
    constructor() ERC20("Fee token", "FEE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

/// @dev Shared two-chain setup: "C-Chain" and "T&E L1" are two MockTeleporterMessengers in one EVM.
abstract contract IcmFixtures is Fixtures {
    bytes32 internal constant L1_ID = keccak256("tne.test.blockchain.l1");
    bytes32 internal constant CCHAIN_ID = keccak256("tne.test.blockchain.cchain");

    MockTeleporterMessenger internal l1Messenger;
    MockTeleporterMessenger internal cMessenger;
    address internal relayer;

    function setUp() public virtual override {
        super.setUp();
        relayer = makeAddr("relayer");
        vm.startPrank(admin);
        l1Messenger = new MockTeleporterMessenger(L1_ID);
        cMessenger = new MockTeleporterMessenger(CCHAIN_ID);
        l1Messenger.grantRole(Roles.RELAYER_ROLE, relayer);
        cMessenger.grantRole(Roles.RELAYER_ROLE, relayer);
        vm.stopPrank();
    }

    /// @dev Delivers message `id`, sent on `from`, through `to` as the relayer would.
    function _relay(MockTeleporterMessenger from, MockTeleporterMessenger to, bytes32 id) internal {
        MockTeleporterMessenger.SentMessage memory m = from.sentMessage(id);
        _deliver(to, from.blockchainID(), id, m);
    }

    /// @dev Delivers an already-fetched message: the only external call is `to.deliver`, so `vm.expectEmit` /
    ///      `vm.expectRevert` may be armed right before it.
    function _deliver(MockTeleporterMessenger to, bytes32 source, bytes32 id, MockTeleporterMessenger.SentMessage memory m)
        internal
    {
        vm.prank(relayer);
        to.deliver(source, id, m.originSender, m.destinationAddress, m.message);
    }

    /// @dev Delivers through `to` a message claiming to come from `source` / `sender` (a relayer passing on
    ///      whatever it was given).
    function _deliverRaw(MockTeleporterMessenger to, bytes32 source, address sender, address destination, bytes memory payload)
        internal
    {
        bytes32 id = keccak256(abi.encode("tne.test.raw", source, sender, destination, payload, block.timestamp));
        vm.prank(relayer);
        to.deliver(source, id, sender, destination, payload);
    }
}

contract MockTeleporterMessengerTest is IcmFixtures {
    RecordingReceiver internal receiver;
    address internal app;

    function setUp() public override {
        super.setUp();
        receiver = new RecordingReceiver();
        app = makeAddr("app");
    }

    function _input(address destination, bytes memory message) internal pure returns (TeleporterMessageInput memory) {
        address[] memory allowed = new address[](1);
        allowed[0] = address(0xBEEF);
        return TeleporterMessageInput({
            destinationBlockchainID: CCHAIN_ID,
            destinationAddress: destination,
            feeInfo: TeleporterFeeInfo({feeTokenAddress: address(0), amount: 0}),
            requiredGasLimit: 123_456,
            allowedRelayerAddresses: allowed,
            message: message
        });
    }

    function test_constructor() public {
        assertEq(l1Messenger.blockchainID(), L1_ID, "blockchainID");
        assertTrue(l1Messenger.hasRole(Roles.RELAYER_ROLE, admin), "deployer relays");
        assertTrue(l1Messenger.hasRole(l1Messenger.DEFAULT_ADMIN_ROLE(), admin), "deployer administers");
        assertEq(l1Messenger.messageNonce(), 0, "no message yet");
        vm.expectRevert(MockTeleporterMessenger.ZeroBlockchainID.selector);
        new MockTeleporterMessenger(bytes32(0));
    }

    function test_send_storesTheMessageAndEmits() public {
        bytes memory payload = abi.encode("hello", uint256(7));
        bytes32 expectedId = keccak256(abi.encode(L1_ID, uint256(1)));
        vm.expectEmit(true, true, true, true, address(l1Messenger));
        emit MockTeleporterMessenger.MessageSent(expectedId, CCHAIN_ID, address(receiver), app, payload);
        vm.prank(app);
        bytes32 id = l1Messenger.sendCrossChainMessage(_input(address(receiver), payload));

        assertEq(id, expectedId, "messageID = keccak256(blockchainID, nonce)");
        assertEq(id, l1Messenger.calculateMessageID(1), "calculateMessageID");
        assertEq(l1Messenger.messageNonce(), 1, "nonce");
        MockTeleporterMessenger.SentMessage memory m = l1Messenger.sentMessage(id);
        assertEq(m.nonce, 1, "stored nonce");
        assertEq(m.destinationBlockchainID, CCHAIN_ID, "destination chain");
        assertEq(m.destinationAddress, address(receiver), "destination");
        assertEq(m.originSender, app, "origin sender");
        assertEq(m.requiredGasLimit, 123_456, "gas limit");
        assertEq(m.allowedRelayerAddresses.length, 1, "allowed relayers");
        assertEq(m.allowedRelayerAddresses[0], address(0xBEEF), "allowed relayer");
        assertEq(keccak256(m.message), keccak256(payload), "payload");

        vm.prank(app);
        bytes32 second = l1Messenger.sendCrossChainMessage(_input(address(receiver), payload));
        assertEq(second, keccak256(abi.encode(L1_ID, uint256(2))), "second id");
        assertNotEq(uint256(second), uint256(id), "ids are unique");
    }

    function test_send_rejectsBadInput() public {
        TeleporterMessageInput memory input = _input(address(receiver), "x");
        input.destinationBlockchainID = bytes32(0);
        vm.expectRevert(MockTeleporterMessenger.ZeroBlockchainID.selector);
        l1Messenger.sendCrossChainMessage(input);

        input = _input(address(0), "x");
        vm.expectRevert(MockTeleporterMessenger.ZeroDestination.selector);
        l1Messenger.sendCrossChainMessage(input);

        input = _input(address(receiver), "x");
        input.feeInfo = TeleporterFeeInfo({feeTokenAddress: address(usdc), amount: 1});
        vm.expectRevert(abi.encodeWithSelector(MockTeleporterMessenger.FeeNotSupported.selector, address(usdc), 1));
        l1Messenger.sendCrossChainMessage(input);
        assertEq(l1Messenger.messageNonce(), 0, "nothing sent");
    }

    function test_sentMessage_revertsForUnknownId() public {
        vm.expectRevert(abi.encodeWithSelector(MockTeleporterMessenger.UnknownMessage.selector, bytes32(uint256(1))));
        l1Messenger.sentMessage(bytes32(uint256(1)));
    }

    function test_deliver_callsTheReceiverAsTheMessenger() public {
        vm.prank(app);
        bytes32 id = l1Messenger.sendCrossChainMessage(_input(address(receiver), "payload"));
        assertFalse(cMessenger.delivered(id), "not yet delivered");
        MockTeleporterMessenger.SentMessage memory m = l1Messenger.sentMessage(id);

        vm.expectEmit(true, true, true, true, address(cMessenger));
        emit MockTeleporterMessenger.MessageDelivered(id, L1_ID, address(receiver), app, relayer);
        _deliver(cMessenger, L1_ID, id, m);

        assertTrue(cMessenger.delivered(id), "delivered");
        assertEq(receiver.calls(), 1, "called once");
        assertEq(receiver.lastSource(), L1_ID, "source chain");
        assertEq(receiver.lastSender(), app, "origin sender");
        assertEq(receiver.lastCaller(), address(cMessenger), "msg.sender is the destination messenger");
        assertEq(keccak256(receiver.lastMessage()), keccak256(bytes("payload")), "payload");
    }

    function test_deliver_onlyRelayer() public {
        address stranger = makeAddr("stranger");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.RELAYER_ROLE)
        );
        vm.prank(stranger);
        cMessenger.deliver(L1_ID, bytes32(uint256(1)), app, address(receiver), "x");
    }

    function test_deliver_isIdempotentPerMessageId() public {
        vm.prank(app);
        bytes32 id = l1Messenger.sendCrossChainMessage(_input(address(receiver), "once"));
        _relay(l1Messenger, cMessenger, id);
        _relay(l1Messenger, cMessenger, id);
        vm.prank(relayer);
        cMessenger.deliver(L1_ID, id, app, address(receiver), "a different payload under the same id");
        assertEq(receiver.calls(), 1, "a message is delivered at most once");
        assertEq(keccak256(receiver.lastMessage()), keccak256(bytes("once")), "first delivery stands");
    }

    function test_deliver_aRejectedMessageStaysPendingAndCanBeDeliveredLater() public {
        vm.prank(app);
        bytes32 id = l1Messenger.sendCrossChainMessage(_input(address(receiver), "retry me"));
        receiver.setRejecting(true);
        MockTeleporterMessenger.SentMessage memory m = l1Messenger.sentMessage(id);
        vm.expectRevert(RecordingReceiver.ReceiverRejected.selector);
        vm.prank(relayer);
        cMessenger.deliver(L1_ID, id, m.originSender, m.destinationAddress, m.message);
        assertFalse(cMessenger.delivered(id), "still pending");

        receiver.setRejecting(false);
        _relay(l1Messenger, cMessenger, id);
        assertTrue(cMessenger.delivered(id), "delivered on retry");
        assertEq(receiver.calls(), 1, "called once");
    }

    function test_deliver_revertsForAnAddressWithoutCode() public {
        address noCode = makeAddr("no code");
        vm.expectRevert();
        vm.prank(relayer);
        cMessenger.deliver(L1_ID, bytes32(uint256(9)), app, noCode, "x");
        assertFalse(cMessenger.delivered(bytes32(uint256(9))), "not recorded");
    }
}

contract IndexIcmTest is IcmFixtures {
    uint64 internal constant PRICE = 2_450_000;
    uint128 internal constant VOLUME = 600_000;

    bytes32 internal key;
    bytes32 internal otherKey;
    IndexBroadcaster internal broadcaster;
    IndexMirror internal mirror;
    IndexFeed internal indexFeed;
    IndexFeed internal mirrorFeed;
    address internal recorder;
    address[5] internal buyers;
    address[5] internal sellers;

    function setUp() public override {
        super.setUp();
        key = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        otherKey = DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0);
        recorder = makeAddr("recorder");
        for (uint256 i = 0; i < 5; ++i) {
            buyers[i] = makeAddr(string.concat("buyer", vm.toString(i)));
            sellers[i] = makeAddr(string.concat("seller", vm.toString(i)));
        }
        vm.startPrank(admin);
        index.grantRole(Roles.RECORDER_ROLE, recorder);
        // The broadcaster is deployed first (the mirror needs its address), then pointed at the mirror.
        broadcaster = new IndexBroadcaster(admin, l1Messenger, index, bytes32(0), address(0));
        mirror = new IndexMirror(admin, address(cMessenger), L1_ID, address(broadcaster));
        broadcaster.setDestination(CCHAIN_ID, address(mirror));
        vm.stopPrank();
        indexFeed = new IndexFeed(index, key, "DGT.G2.EUW.D2 on the L1");
        mirrorFeed = new IndexFeed(mirror, key, "DGT.G2.EUW.D2 on C-Chain");
    }

    // ── helpers ─────────────────────────────────────────────────────────────────────────

    /// @dev Five arm's-length prints of equal volume at `price` in the current period (a SUFFICIENT period).
    function _recordSufficient(bytes32 k, uint64 price) internal {
        for (uint256 i = 0; i < 5; ++i) {
            vm.prank(recorder);
            index.recordPrint(k, price, VOLUME, buyers[i], sellers[i]);
        }
    }

    /// @dev Prints a sufficient period at `price`, moves to the next period and publishes everything pending.
    function _publishedPeriod(bytes32 k, uint64 price) internal returns (uint64 period) {
        period = index.currentPeriod();
        _recordSufficient(k, price);
        _warpToNextPeriod();
        _publishPending(k);
    }

    function _broadcastAndRelay(bytes32 k) internal returns (bytes32 id) {
        id = broadcaster.broadcast(k);
        _relay(l1Messenger, cMessenger, id);
    }

    function _assertSamePoint(IndexPoint memory a, IndexPoint memory b, string memory what) internal pure {
        assertEq(a.period, b.period, string.concat(what, ": period"));
        assertEq(a.value, b.value, string.concat(what, ": value"));
        assertEq(a.vwap, b.vwap, string.concat(what, ": vwap"));
        assertEq(a.publishedAt, b.publishedAt, string.concat(what, ": publishedAt"));
        assertEq(a.n, b.n, string.concat(what, ": n"));
        assertEq(a.pairs, b.pairs, string.concat(what, ": pairs"));
        assertEq(a.flags, b.flags, string.concat(what, ": flags"));
        assertEq(a.volume, b.volume, string.concat(what, ": volume"));
    }

    // ── construction ────────────────────────────────────────────────────────────────────

    function test_constructors() public {
        assertEq(address(broadcaster.messenger()), address(l1Messenger), "broadcaster messenger");
        assertEq(address(broadcaster.index()), address(index), "broadcaster index");
        assertEq(broadcaster.destinationBlockchainID(), CCHAIN_ID, "destination chain");
        assertEq(broadcaster.mirror(), address(mirror), "mirror");
        assertEq(broadcaster.destinationEpoch(), 1, "first destination");
        assertEq(broadcaster.REQUIRED_GAS_LIMIT(), 300_000, "gas limit");
        assertTrue(broadcaster.hasRole(Roles.GOVERNOR_ROLE, admin), "broadcaster governor");
        assertEq(address(mirror.messenger()), address(cMessenger), "mirror messenger");
        assertEq(mirror.sourceBlockchainID(), L1_ID, "mirror source chain");
        assertEq(mirror.broadcaster(), address(broadcaster), "mirror broadcaster");
        assertTrue(mirror.hasRole(mirror.DEFAULT_ADMIN_ROLE(), admin), "mirror admin");

        IndexBroadcaster direct = new IndexBroadcaster(admin, l1Messenger, index, CCHAIN_ID, address(mirror));
        assertEq(direct.mirror(), address(mirror), "destination set in the constructor");
        assertEq(direct.destinationEpoch(), 1, "epoch 1");

        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new IndexBroadcaster(address(0), l1Messenger, index, CCHAIN_ID, address(mirror));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new IndexBroadcaster(admin, ITeleporterMessenger(address(0)), index, CCHAIN_ID, address(mirror));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new IndexBroadcaster(admin, l1Messenger, IIndexSource(address(0)), CCHAIN_ID, address(mirror));
        vm.expectRevert(IcmApp.ZeroBlockchainID.selector);
        new IndexBroadcaster(admin, l1Messenger, index, bytes32(0), address(mirror));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new IndexBroadcaster(admin, l1Messenger, index, CCHAIN_ID, address(0));

        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new IndexMirror(admin, address(0), L1_ID, address(broadcaster));
        vm.expectRevert(IcmApp.ZeroBlockchainID.selector);
        new IndexMirror(admin, address(cMessenger), bytes32(0), address(broadcaster));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new IndexMirror(admin, address(cMessenger), L1_ID, address(0));
    }

    // ── routing ─────────────────────────────────────────────────────────────────────────

    function test_broadcast_sendsTheLatestPointToTheMirror() public {
        _publishedPeriod(key, PRICE);
        IndexPoint memory p = index.latest(key);
        bytes32 expectedId = l1Messenger.calculateMessageID(1);

        vm.expectEmit(true, true, true, true, address(broadcaster));
        emit IndexBroadcaster.PointBroadcast(key, p.period, expectedId, p.value, p.flags, p.publishedAt);
        bytes32 id = broadcaster.broadcast(key);

        assertEq(id, expectedId, "message id");
        MockTeleporterMessenger.SentMessage memory m = l1Messenger.sentMessage(id);
        assertEq(m.destinationBlockchainID, CCHAIN_ID, "to C-Chain");
        assertEq(m.destinationAddress, address(mirror), "to the mirror");
        assertEq(m.originSender, address(broadcaster), "from the broadcaster");
        assertEq(m.requiredGasLimit, 300_000, "required gas limit");
        assertEq(m.allowedRelayerAddresses.length, 0, "any relayer");
        assertEq(keccak256(m.message), keccak256(abi.encode(uint8(1), key, p)), "payload = (INDEX_POINT, key, point)");
        assertEq(broadcaster.lastBroadcast(key, p.period), p.publishedAt, "recorded");
    }

    function test_relayedPoint_isServedByTheMirrorAndItsFeed() public {
        _publishedPeriod(key, PRICE);
        uint64 second = _publishedPeriod(key, PRICE + 25_000);
        IndexPoint memory p = index.latest(key);
        assertEq(p.period, second, "newest published period");
        bytes32 id = broadcaster.broadcast(key);
        MockTeleporterMessenger.SentMessage memory m = l1Messenger.sentMessage(id);

        vm.expectEmit(true, true, false, true, address(mirror));
        emit IndexMirror.KeyAdded(key, second);
        vm.expectEmit(true, true, false, true, address(mirror));
        emit IndexMirror.PointMirrored(key, p.period, p.value, p.vwap, p.n, p.pairs, p.flags, p.volume, p.publishedAt);
        _deliver(cMessenger, L1_ID, id, m);

        _assertSamePoint(mirror.latest(key), p, "latest");
        _assertSamePoint(mirror.pointAt(key, second), p, "pointAt");
        IndexMirror.KeyInfo memory info = mirror.keyInfo(key);
        assertTrue(info.known, "known");
        assertEq(info.latestPeriod, second, "latest period");
        assertEq(info.points, 1, "one point");
        assertEq(info.updatedAt, block.timestamp, "updatedAt");
        assertEq(mirror.keys().length, 1, "one key");
        assertEq(mirror.keys()[0], key, "the key");

        _assertFeedsAgree(second);
        (, int256 answer,,,) = mirrorFeed.latestRoundData();
        assertEq(answer, int256(uint256(PRICE + 25_000)), "answer = VWAP");
        vm.expectRevert(IndexFeed.NoData.selector);
        mirrorFeed.getRoundData(uint80(second - 1)); // published on the L1, never broadcast
    }

    /// @dev The C-Chain feed (over the mirror) answers exactly as the L1 feed (over the index), for the latest
    ///      round and for round `period`.
    function _assertFeedsAgree(uint64 period) internal view {
        (uint80 r1, int256 a1, uint256 s1, uint256 u1, uint80 ar1) = indexFeed.latestRoundData();
        (uint80 r2, int256 a2, uint256 s2, uint256 u2, uint80 ar2) = mirrorFeed.latestRoundData();
        assertEq(uint256(r2), uint256(r1), "roundId");
        assertEq(a2, a1, "answer");
        assertEq(s2, s1, "startedAt");
        assertEq(u2, u1, "updatedAt");
        assertEq(uint256(ar2), uint256(ar1), "answeredInRound");

        (r1, a1, s1, u1, ar1) = indexFeed.getRoundData(uint80(period));
        (r2, a2, s2, u2, ar2) = mirrorFeed.getRoundData(uint80(period));
        assertEq(uint256(r2), uint256(r1), "round: roundId");
        assertEq(a2, a1, "round: answer");
        assertEq(s2, s1, "round: startedAt");
        assertEq(u2, u1, "round: updatedAt");
        assertEq(uint256(ar2), uint256(ar1), "round: answeredInRound");
    }

    function test_mirrorFeed_hasNoDataBeforeTheFirstPoint() public {
        vm.expectRevert(IndexFeed.NoData.selector);
        mirrorFeed.latestRoundData();
        IndexPoint memory none = mirror.latest(key);
        assertEq(none.publishedAt, 0, "zero point");
        assertFalse(mirror.keyInfo(key).known, "unknown");
    }

    function test_broadcast_revertsBeforeAnyPublication() public {
        vm.expectRevert(abi.encodeWithSelector(IndexBroadcaster.NothingPublished.selector, key, uint64(0)));
        broadcaster.broadcast(key);
    }

    function test_broadcast_revertsWithoutADestination() public {
        _publishedPeriod(key, PRICE);
        IndexBroadcaster unset = new IndexBroadcaster(admin, l1Messenger, index, bytes32(0), address(0));
        assertEq(unset.destinationEpoch(), 0, "no destination");
        vm.expectRevert(IndexBroadcaster.DestinationNotSet.selector);
        unset.broadcast(key);
    }

    function test_broadcast_sendsEachVersionOfAPointOnce() public {
        _publishedPeriod(key, PRICE);
        IndexPoint memory p = index.latest(key);
        broadcaster.broadcast(key);
        vm.expectRevert(abi.encodeWithSelector(IndexBroadcaster.AlreadyBroadcast.selector, key, p.period, p.publishedAt));
        broadcaster.broadcast(key);
        vm.expectRevert(abi.encodeWithSelector(IndexBroadcaster.AlreadyBroadcast.selector, key, p.period, p.publishedAt));
        broadcaster.broadcastPeriod(key, p.period);
        assertEq(l1Messenger.messageNonce(), 1, "one message");
    }

    function test_releasedHold_isBroadcastAgainAndReplacesThePeriodOnTheMirror() public {
        _publishedPeriod(key, PRICE);
        _broadcastAndRelay(key);
        uint64 jump = _publishedPeriod(key, 3_310_000); // +35%: held
        IndexPoint memory held = index.latest(key);
        assertEq(held.flags, IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "held on the L1");
        _broadcastAndRelay(key);
        assertEq(mirror.latest(key).flags, held.flags, "held on the mirror");
        (, int256 heldAnswer,,,) = mirrorFeed.latestRoundData();
        assertEq(heldAnswer, int256(uint256(PRICE)), "feed answers the carried official value");

        vm.warp(block.timestamp + 10 minutes);
        vm.prank(admin);
        index.releaseHold(key, jump);
        IndexPoint memory released = index.latest(key);
        assertEq(released.flags, IndexFlags.SUFFICIENT | IndexFlags.RELEASED, "released");
        assertGt(released.publishedAt, held.publishedAt, "release time");

        _broadcastAndRelay(key);
        _assertSamePoint(mirror.latest(key), released, "released point mirrored");
        assertEq(mirror.keyInfo(key).points, 2, "same period replaced, not added");
        (, int256 answer,, uint256 updatedAt,) = mirrorFeed.latestRoundData();
        assertEq(answer, int256(uint256(3_310_000)), "feed answers the released VWAP");
        assertEq(updatedAt, released.publishedAt, "updatedAt = release time");
    }

    function test_broadcastPeriod_backfillsHistoryWithoutMovingLatest() public {
        uint64 first = _publishedPeriod(key, PRICE);
        uint64 second = _publishedPeriod(key, PRICE + 5_000);
        _broadcastAndRelay(key);
        bytes32 id = broadcaster.broadcastPeriod(key, first);
        _relay(l1Messenger, cMessenger, id);

        assertEq(mirror.latest(key).period, second, "latest unchanged");
        _assertSamePoint(mirror.pointAt(key, first), index.pointAt(key, first), "history");
        assertEq(mirror.keyInfo(key).points, 2, "two points");
        (, int256 answer,,,) = mirrorFeed.getRoundData(uint80(first));
        assertEq(answer, int256(uint256(PRICE)), "history readable through the feed");
    }

    function test_broadcastPeriod_revertsForAnUnpublishedPeriod() public {
        uint64 p = _publishedPeriod(key, PRICE);
        vm.expectRevert(abi.encodeWithSelector(IndexBroadcaster.NothingPublished.selector, key, p + 1));
        broadcaster.broadcastPeriod(key, p + 1);
    }

    function test_setDestination_governorOnly_andANewDestinationMaySendAgain() public {
        _publishedPeriod(key, PRICE);
        _broadcastAndRelay(key);

        address stranger = makeAddr("stranger");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        broadcaster.setDestination(CCHAIN_ID, stranger);

        vm.startPrank(admin);
        vm.expectRevert(IcmApp.ZeroBlockchainID.selector);
        broadcaster.setDestination(bytes32(0), address(mirror));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        broadcaster.setDestination(CCHAIN_ID, address(0));
        IndexMirror fresh = new IndexMirror(admin, address(cMessenger), L1_ID, address(broadcaster));
        vm.expectEmit(true, true, false, true, address(broadcaster));
        emit IndexBroadcaster.DestinationUpdated(CCHAIN_ID, address(fresh), 2);
        broadcaster.setDestination(CCHAIN_ID, address(fresh));
        vm.stopPrank();

        assertEq(broadcaster.lastBroadcast(key, index.latest(key).period), 0, "nothing sent to the new mirror yet");
        _broadcastAndRelay(key);
        _assertSamePoint(fresh.latest(key), index.latest(key), "new mirror filled");
    }

    // ── sender and source allowlists ────────────────────────────────────────────────────

    function test_mirror_acceptsOnlyItsMessenger() public {
        _publishedPeriod(key, PRICE);
        bytes memory payload = abi.encode(uint8(1), key, index.latest(key));
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedMessenger.selector, address(this)));
        mirror.receiveTeleporterMessage(L1_ID, address(broadcaster), payload);
        // the other chain's messenger is not this mirror's messenger either
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedMessenger.selector, address(l1Messenger)));
        vm.prank(relayer);
        l1Messenger.deliver(L1_ID, bytes32(uint256(77)), address(broadcaster), address(mirror), payload);
    }

    function test_mirror_acceptsOnlyTheConfiguredSourceChainAndBroadcaster() public {
        _publishedPeriod(key, PRICE);
        bytes memory payload = abi.encode(uint8(1), key, index.latest(key));
        bytes32 otherChain = keccak256("another L1");

        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, otherChain, address(broadcaster)));
        _deliverRaw(cMessenger, otherChain, address(broadcaster), address(mirror), payload);

        address impostor = makeAddr("impostor broadcaster");
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, L1_ID, impostor));
        _deliverRaw(cMessenger, L1_ID, impostor, address(mirror), payload);

        // a second broadcaster on the right chain (e.g. deployed by anyone over the same index) is refused too
        IndexBroadcaster rogue = new IndexBroadcaster(admin, l1Messenger, index, CCHAIN_ID, address(mirror));
        bytes32 id = rogue.broadcast(key);
        MockTeleporterMessenger.SentMessage memory m = l1Messenger.sentMessage(id);
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, L1_ID, address(rogue)));
        vm.prank(relayer);
        cMessenger.deliver(L1_ID, id, m.originSender, m.destinationAddress, m.message);
        assertFalse(mirror.keyInfo(key).known, "nothing stored");
    }

    function test_mirror_rejectsMalformedAndForeignPayloads() public {
        vm.expectRevert(IcmMessages.MalformedMessage.selector);
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), hex"01");
        vm.expectRevert(IcmMessages.MalformedMessage.selector);
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint256(256), key));
        vm.expectRevert(abi.encodeWithSelector(IcmMessages.UnknownMessageKind.selector, uint8(2)));
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint8(2), address(this), 1e6));
    }

    // ── replay protection and monotonicity ──────────────────────────────────────────────

    function test_replayedMessage_isDeliveredOnce() public {
        _publishedPeriod(key, PRICE);
        bytes32 id = _broadcastAndRelay(key);
        uint64 updatedAt = mirror.keyInfo(key).updatedAt;
        vm.warp(block.timestamp + 1 minutes);
        _relay(l1Messenger, cMessenger, id);
        assertEq(mirror.keyInfo(key).updatedAt, updatedAt, "second delivery is a no-op");
        assertEq(mirror.keyInfo(key).points, 1, "one point");
    }

    function test_samePointUnderANewMessage_isIgnored() public {
        _publishedPeriod(key, PRICE);
        IndexPoint memory p = index.latest(key);
        _broadcastAndRelay(key);
        vm.warp(block.timestamp + 1 minutes);
        vm.expectEmit(true, true, false, true, address(mirror));
        emit IndexMirror.StalePointIgnored(key, p.period, p.publishedAt, p.publishedAt);
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint8(1), key, p));
        assertEq(mirror.keyInfo(key).updatedAt, block.timestamp - 1 minutes, "not rewritten");
    }

    function test_mirror_isMonotonicByPeriod() public {
        uint64 first = _publishedPeriod(key, PRICE);
        IndexPoint memory older = index.latest(key);
        uint64 second = _publishedPeriod(key, PRICE + 10_000);
        IndexPoint memory newer = index.latest(key);
        assertEq(first + 1, second, "consecutive periods");

        // newer first, then the older point arrives late
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint8(1), key, newer));
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint8(1), key, older));
        _assertSamePoint(mirror.latest(key), newer, "latest stays at the newest period");
        _assertSamePoint(mirror.pointAt(key, first), older, "late point kept as history");

        // a stale version of the newest period (older publishedAt) is ignored
        IndexPoint memory stale = IndexPoint({
            period: newer.period,
            value: 1,
            vwap: newer.vwap,
            publishedAt: newer.publishedAt - 1,
            n: newer.n,
            pairs: newer.pairs,
            flags: newer.flags,
            volume: newer.volume
        });
        vm.expectEmit(true, true, false, true, address(mirror));
        emit IndexMirror.StalePointIgnored(key, second, stale.publishedAt, newer.publishedAt);
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint8(1), key, stale));
        _assertSamePoint(mirror.latest(key), newer, "stale version ignored");

        // keys are independent
        uint64 g4 = _publishedPeriod(otherKey, 620_000);
        IndexPoint memory g4Point = index.latest(otherKey);
        _deliverRaw(cMessenger, L1_ID, address(broadcaster), address(mirror), abi.encode(uint8(1), otherKey, g4Point));
        assertEq(mirror.latest(otherKey).period, g4, "other key");
        assertEq(mirror.latest(key).period, second, "first key unchanged");
        assertEq(mirror.keys().length, 2, "two keys");
    }

    function test_mirror_receiveFitsTheRequiredGasLimit() public {
        _publishedPeriod(key, PRICE);
        bytes memory payload = abi.encode(uint8(1), key, index.latest(key));
        uint256 gasLimit = broadcaster.REQUIRED_GAS_LIMIT();
        vm.prank(address(cMessenger));
        mirror.receiveTeleporterMessage{gas: gasLimit}(L1_ID, address(broadcaster), payload);
        assertTrue(mirror.keyInfo(key).known, "stored within the gas limit (first key: most expensive path)");
    }

    // ── labels ──────────────────────────────────────────────────────────────────────────

    function test_mirror_labels() public {
        vm.expectEmit(true, false, false, true, address(mirror));
        emit IndexMirror.KeyLabelled(key, "DGT.G2.EUW.D2");
        vm.prank(admin);
        mirror.setLabel(key, "DGT.G2.EUW.D2");
        assertEq(mirror.label(key), "DGT.G2.EUW.D2", "label");
        assertEq(mirror.label(otherKey), "", "unlabelled");

        vm.startPrank(admin);
        vm.expectRevert(IndexMirror.InvalidLabel.selector);
        mirror.setLabel(key, "");
        vm.expectRevert(IndexMirror.InvalidLabel.selector);
        mirror.setLabel(key, "DGT.G2.EUW.D2 with a description far too long for the 64-byte label limit");
        vm.stopPrank();

        address stranger = makeAddr("stranger");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        mirror.setLabel(key, "X");
    }
}

contract SettlementBridgeTest is IcmFixtures {
    uint256 internal constant AMOUNT = 1_000e6;

    SettlementTokenHome internal home;
    SettlementTokenRemote internal remote;
    address internal alice;
    address internal bob;

    function setUp() public override {
        super.setUp();
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        vm.startPrank(admin);
        home = new SettlementTokenHome(admin, address(cMessenger), usdc);
        remote = new SettlementTokenRemote(admin, address(l1Messenger), CCHAIN_ID, address(home));
        home.setRemote(L1_ID, address(remote));
        vm.stopPrank();
        _fund(alice, 10_000e6);
        vm.prank(alice);
        usdc.approve(address(home), type(uint256).max);
    }

    function _toRemote(address from, address to, uint256 amount) internal returns (bytes32 id) {
        vm.prank(from);
        id = home.send(to, amount);
        _relay(cMessenger, l1Messenger, id);
    }

    function _toHome(address from, address to, uint256 amount) internal returns (bytes32 id) {
        vm.prank(from);
        id = remote.send(to, amount);
        _relay(l1Messenger, cMessenger, id);
    }

    function test_metadataAndConfiguration() public {
        assertEq(remote.name(), "USDC (bridged via ICM)", "name");
        assertEq(remote.symbol(), "USDC.e", "symbol");
        assertEq(uint256(remote.decimals()), 6, "decimals");
        assertEq(remote.homeBlockchainID(), CCHAIN_ID, "home chain");
        assertEq(remote.home(), address(home), "home");
        assertEq(address(remote.messenger()), address(l1Messenger), "remote messenger");
        assertEq(address(home.token()), address(usdc), "home token");
        assertEq(home.remoteBlockchainID(), L1_ID, "remote chain");
        assertEq(home.remote(), address(remote), "remote");
        assertEq(address(home.messenger()), address(cMessenger), "home messenger");
        assertEq(home.REQUIRED_GAS_LIMIT(), 200_000, "home gas limit");
        assertEq(remote.REQUIRED_GAS_LIMIT(), 200_000, "remote gas limit");

        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new SettlementTokenHome(admin, address(cMessenger), IERC20(address(0)));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new SettlementTokenHome(admin, address(0), usdc);
        vm.expectRevert(IcmApp.ZeroBlockchainID.selector);
        new SettlementTokenRemote(admin, address(l1Messenger), bytes32(0), address(home));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new SettlementTokenRemote(admin, address(l1Messenger), CCHAIN_ID, address(0));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        new SettlementTokenRemote(address(0), address(l1Messenger), CCHAIN_ID, address(home));
    }

    function test_setRemote_rules() public {
        SettlementTokenHome fresh = new SettlementTokenHome(admin, address(cMessenger), usdc);
        address stranger = makeAddr("stranger");
        address replacement = makeAddr("replacement");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        fresh.setRemote(L1_ID, address(remote));

        vm.startPrank(admin);
        vm.expectRevert(IcmApp.ZeroBlockchainID.selector);
        fresh.setRemote(bytes32(0), address(remote));
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        fresh.setRemote(L1_ID, address(0));
        vm.expectEmit(true, true, false, true, address(fresh));
        emit SettlementTokenHome.RemoteSet(L1_ID, address(remote));
        fresh.setRemote(L1_ID, address(remote));
        fresh.setRemote(L1_ID, replacement); // nothing locked yet: may change
        vm.stopPrank();

        _toRemote(alice, alice, AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(SettlementTokenHome.OutstandingLocked.selector, AMOUNT));
        vm.prank(admin);
        home.setRemote(L1_ID, replacement);

        _toHome(alice, alice, AMOUNT);
        assertEq(home.locked(), 0, "all returned");
        vm.prank(admin);
        home.setRemote(L1_ID, address(remote)); // allowed again once nothing is outstanding
    }

    function test_roundTrip_locksMintsBurnsAndReleases() public {
        bytes32 expectedId = cMessenger.calculateMessageID(1);
        vm.expectEmit(true, true, true, true, address(home));
        emit SettlementTokenHome.TokensLocked(expectedId, alice, bob, AMOUNT);
        vm.prank(alice);
        bytes32 id = home.send(bob, AMOUNT);
        assertEq(id, expectedId, "message id");

        MockTeleporterMessenger.SentMessage memory m = cMessenger.sentMessage(id);
        assertEq(m.destinationBlockchainID, L1_ID, "to the L1");
        assertEq(m.destinationAddress, address(remote), "to the remote");
        assertEq(m.requiredGasLimit, 200_000, "gas limit");
        assertEq(keccak256(m.message), keccak256(abi.encode(uint8(2), bob, AMOUNT)), "payload = (TRANSFER, recipient, amount)");
        assertEq(home.locked(), AMOUNT, "locked");
        assertEq(usdc.balanceOf(address(home)), AMOUNT, "held");
        assertEq(usdc.balanceOf(alice), 9_000e6, "debited");
        assertEq(remote.totalSupply(), 0, "nothing minted while in flight");

        vm.expectEmit(true, false, false, true, address(remote));
        emit SettlementTokenRemote.TokensBridgedIn(bob, AMOUNT);
        _deliver(l1Messenger, CCHAIN_ID, id, m);
        assertEq(remote.balanceOf(bob), AMOUNT, "minted on the L1");
        assertEq(remote.totalSupply(), home.locked(), "supply == locked");

        bytes32 backId = l1Messenger.calculateMessageID(1);
        vm.expectEmit(true, true, true, true, address(remote));
        emit SettlementTokenRemote.TokensBurned(backId, bob, alice, 400e6);
        vm.prank(bob);
        bytes32 back = remote.send(alice, 400e6);
        assertEq(remote.totalSupply(), 600e6, "burned at once");
        assertEq(home.locked(), AMOUNT, "still locked while in flight");
        MockTeleporterMessenger.SentMessage memory r = l1Messenger.sentMessage(back);
        assertEq(r.destinationBlockchainID, CCHAIN_ID, "to C-Chain");
        assertEq(r.destinationAddress, address(home), "to the home contract");
        assertEq(keccak256(r.message), keccak256(abi.encode(uint8(2), alice, uint256(400e6))), "return payload");

        vm.expectEmit(true, false, false, true, address(home));
        emit SettlementTokenHome.TokensReleased(alice, 400e6);
        _deliver(cMessenger, L1_ID, back, r);
        assertEq(home.locked(), 600e6, "released");
        assertEq(usdc.balanceOf(alice), 9_400e6, "credited on C-Chain");
        assertEq(usdc.balanceOf(address(home)), home.locked(), "balance == locked");
        assertEq(remote.totalSupply(), home.locked(), "supply == locked");
    }

    function test_send_rejectsBadInput() public {
        SettlementTokenHome unset = new SettlementTokenHome(admin, address(cMessenger), usdc);
        vm.expectRevert(SettlementTokenHome.RemoteNotSet.selector);
        vm.prank(alice);
        unset.send(alice, AMOUNT);

        vm.startPrank(alice);
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        home.send(address(0), AMOUNT);
        vm.expectRevert(SettlementTokenHome.ZeroAmount.selector);
        home.send(bob, 0);
        vm.expectRevert(IcmApp.ZeroAddress.selector);
        remote.send(address(0), 1);
        vm.expectRevert(SettlementTokenRemote.ZeroAmount.selector);
        remote.send(bob, 0);
        vm.expectRevert(abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, alice, 0, 1));
        remote.send(bob, 1);
        vm.stopPrank();
    }

    function test_home_acceptsOnlyItsMessengerAndTheRemote() public {
        _toRemote(alice, alice, AMOUNT);
        bytes memory payload = abi.encode(uint8(2), alice, uint256(1e6));

        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedMessenger.selector, address(this)));
        home.receiveTeleporterMessage(L1_ID, address(remote), payload);

        bytes32 otherChain = keccak256("another L1");
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, otherChain, address(remote)));
        _deliverRaw(cMessenger, otherChain, address(remote), address(home), payload);

        address impostor = makeAddr("impostor");
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, L1_ID, impostor));
        _deliverRaw(cMessenger, L1_ID, impostor, address(home), payload);

        SettlementTokenHome unset = new SettlementTokenHome(admin, address(cMessenger), usdc);
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, L1_ID, address(0)));
        _deliverRaw(cMessenger, L1_ID, address(0), address(unset), payload);

        vm.expectRevert(abi.encodeWithSelector(IcmMessages.UnknownMessageKind.selector, uint8(1)));
        _deliverRaw(cMessenger, L1_ID, address(remote), address(home), abi.encode(uint8(1), alice, uint256(1e6)));
        vm.expectRevert(IcmMessages.MalformedMessage.selector);
        _deliverRaw(cMessenger, L1_ID, address(remote), address(home), hex"02");

        assertEq(home.locked(), AMOUNT, "nothing released");
    }

    function test_remote_acceptsOnlyItsMessengerAndTheHome() public {
        bytes memory payload = abi.encode(uint8(2), alice, uint256(1e6));

        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedMessenger.selector, address(this)));
        remote.receiveTeleporterMessage(CCHAIN_ID, address(home), payload);

        // the C-Chain messenger cannot deliver on the L1 side
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedMessenger.selector, address(cMessenger)));
        _deliverRaw(cMessenger, CCHAIN_ID, address(home), address(remote), payload);

        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, L1_ID, address(home)));
        _deliverRaw(l1Messenger, L1_ID, address(home), address(remote), payload);

        address impostor = makeAddr("impostor home");
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, CCHAIN_ID, impostor));
        _deliverRaw(l1Messenger, CCHAIN_ID, impostor, address(remote), payload);

        // another home contract on C-Chain (anyone can deploy one) cannot mint here
        SettlementTokenHome rogue = new SettlementTokenHome(admin, address(cMessenger), usdc);
        vm.prank(admin);
        rogue.setRemote(L1_ID, address(remote));
        vm.prank(alice);
        usdc.approve(address(rogue), AMOUNT);
        vm.prank(alice);
        bytes32 id = rogue.send(alice, AMOUNT);
        MockTeleporterMessenger.SentMessage memory m = cMessenger.sentMessage(id);
        vm.expectRevert(abi.encodeWithSelector(IcmApp.UnauthorizedSource.selector, CCHAIN_ID, address(rogue)));
        vm.prank(relayer);
        l1Messenger.deliver(CCHAIN_ID, id, m.originSender, m.destinationAddress, m.message);

        assertEq(remote.totalSupply(), 0, "nothing minted");
    }

    function test_replayedTransfer_mintsOnce() public {
        bytes32 id = _toRemote(alice, alice, AMOUNT);
        _relay(cMessenger, l1Messenger, id);
        assertEq(remote.totalSupply(), AMOUNT, "minted once");

        bytes32 back = _toHome(alice, alice, AMOUNT);
        _relay(l1Messenger, cMessenger, back);
        assertEq(usdc.balanceOf(alice), 10_000e6, "released once");
        assertEq(home.locked(), 0, "nothing locked");
    }

    function test_home_neverReleasesMoreThanLocked() public {
        // A home whose "remote" is a key we hold: whatever that remote claims, releases are capped by `locked`.
        address forgedRemote = makeAddr("forged remote");
        SettlementTokenHome capped = new SettlementTokenHome(admin, address(cMessenger), usdc);
        vm.prank(admin);
        capped.setRemote(L1_ID, forgedRemote);
        vm.prank(alice);
        usdc.approve(address(capped), AMOUNT);
        vm.prank(alice);
        capped.send(alice, AMOUNT);

        bytes memory tooMuch = abi.encode(uint8(2), forgedRemote, AMOUNT + 1);
        vm.expectRevert(abi.encodeWithSelector(SettlementTokenHome.ExceedsLocked.selector, AMOUNT + 1, AMOUNT));
        _deliverRaw(cMessenger, L1_ID, forgedRemote, address(capped), tooMuch);
        assertEq(capped.locked(), AMOUNT, "unchanged");
        assertEq(usdc.balanceOf(address(capped)), AMOUNT, "balance intact");
    }

    function test_home_creditsWhatActuallyArrived() public {
        FeeOnTransferToken fee = new FeeOnTransferToken();
        SettlementTokenHome feeHome = new SettlementTokenHome(admin, address(cMessenger), IERC20(address(fee)));
        SettlementTokenRemote feeRemote = new SettlementTokenRemote(admin, address(l1Messenger), CCHAIN_ID, address(feeHome));
        vm.prank(admin);
        feeHome.setRemote(L1_ID, address(feeRemote));
        fee.mint(alice, AMOUNT);
        vm.startPrank(alice);
        fee.approve(address(feeHome), AMOUNT);
        bytes32 id = feeHome.send(alice, AMOUNT);
        vm.stopPrank();
        _relay(cMessenger, l1Messenger, id);

        assertEq(fee.balanceOf(address(feeHome)), AMOUNT * 99 / 100, "1% taken by the token");
        assertEq(feeHome.locked(), AMOUNT * 99 / 100, "locked = received");
        assertEq(feeRemote.totalSupply(), feeHome.locked(), "minted = locked");
    }

    function test_receivesFitTheRequiredGasLimits() public {
        uint256 toRemoteGas = home.REQUIRED_GAS_LIMIT();
        uint256 toHomeGas = remote.REQUIRED_GAS_LIMIT();
        vm.prank(alice);
        home.send(alice, AMOUNT);
        vm.prank(address(l1Messenger));
        remote.receiveTeleporterMessage{gas: toRemoteGas}(CCHAIN_ID, address(home), abi.encode(uint8(2), alice, AMOUNT));
        assertEq(remote.balanceOf(alice), AMOUNT, "minted within the gas limit (to a fresh account)");

        vm.prank(alice);
        remote.send(bob, AMOUNT);
        vm.prank(address(cMessenger));
        home.receiveTeleporterMessage{gas: toHomeGas}(L1_ID, address(remote), abi.encode(uint8(2), bob, AMOUNT));
        assertEq(usdc.balanceOf(bob), AMOUNT, "released within the gas limit (to a fresh account)");
    }
}

/// @dev Random sends in both directions and out-of-order relaying between the two mock chains.
contract BridgeHandler is Test {
    MockTeleporterMessenger public immutable cMessenger;
    MockTeleporterMessenger public immutable l1Messenger;
    SettlementTokenHome public immutable home;
    SettlementTokenRemote public immutable remote;
    MockUSDC public immutable usdc;

    address[] internal actors;
    bytes32[] internal pendingIds;
    bool[] internal pendingToRemote;

    uint256 public inFlightToRemote;
    uint256 public inFlightToHome;
    uint256 public sends;
    uint256 public backHome;
    uint256 public relays;

    constructor(
        MockTeleporterMessenger cMessenger_,
        MockTeleporterMessenger l1Messenger_,
        SettlementTokenHome home_,
        SettlementTokenRemote remote_,
        MockUSDC usdc_,
        address[] memory actors_
    ) {
        cMessenger = cMessenger_;
        l1Messenger = l1Messenger_;
        home = home_;
        remote = remote_;
        usdc = usdc_;
        actors = actors_;
    }

    function pendingCount() external view returns (uint256) {
        return pendingIds.length;
    }

    function sendToRemote(uint256 actorSeed, uint256 recipientSeed, uint256 amount) external {
        address from = actors[actorSeed % actors.length];
        uint256 balance = usdc.balanceOf(from);
        if (balance == 0) return;
        amount = bound(amount, 1, balance);
        vm.prank(from);
        bytes32 id = home.send(actors[recipientSeed % actors.length], amount);
        pendingIds.push(id);
        pendingToRemote.push(true);
        inFlightToRemote += amount;
        ++sends;
    }

    function sendToHome(uint256 actorSeed, uint256 recipientSeed, uint256 amount) external {
        address from = actors[actorSeed % actors.length];
        uint256 balance = remote.balanceOf(from);
        if (balance == 0) return;
        amount = bound(amount, 1, balance);
        vm.prank(from);
        bytes32 id = remote.send(actors[recipientSeed % actors.length], amount);
        pendingIds.push(id);
        pendingToRemote.push(false);
        inFlightToHome += amount;
        ++backHome;
    }

    function relay(uint256 seed) external {
        uint256 n = pendingIds.length;
        if (n == 0) return;
        uint256 i = seed % n;
        bytes32 id = pendingIds[i];
        bool toRemote = pendingToRemote[i];
        pendingIds[i] = pendingIds[n - 1];
        pendingToRemote[i] = pendingToRemote[n - 1];
        pendingIds.pop();
        pendingToRemote.pop();

        MockTeleporterMessenger from = toRemote ? cMessenger : l1Messenger;
        MockTeleporterMessenger to = toRemote ? l1Messenger : cMessenger;
        MockTeleporterMessenger.SentMessage memory m = from.sentMessage(id);
        (, , uint256 amount) = abi.decode(m.message, (uint8, address, uint256));
        to.deliver(from.blockchainID(), id, m.originSender, m.destinationAddress, m.message);
        // replaying a delivered message changes nothing
        to.deliver(from.blockchainID(), id, m.originSender, m.destinationAddress, m.message);
        if (toRemote) inFlightToRemote -= amount;
        else inFlightToHome -= amount;
        ++relays;
    }
}

/// @notice Bridge conservation under random sends and out-of-order relaying: the remote supply never exceeds what
///         the home contract holds, and locked = remote supply + everything in flight, exactly.
contract SettlementBridgeInvariantTest is IcmFixtures {
    SettlementTokenHome internal home;
    SettlementTokenRemote internal remote;
    BridgeHandler internal handler;
    uint256 internal constant START_BALANCE = 5_000e6;
    address[] internal actors;

    function setUp() public override {
        super.setUp();
        vm.startPrank(admin);
        home = new SettlementTokenHome(admin, address(cMessenger), usdc);
        remote = new SettlementTokenRemote(admin, address(l1Messenger), CCHAIN_ID, address(home));
        home.setRemote(L1_ID, address(remote));
        vm.stopPrank();
        actors.push(makeAddr("Atlas Robotics"));
        actors.push(makeAddr("Meridian Bank AI team"));
        actors.push(makeAddr("Indie developer"));
        handler = new BridgeHandler(cMessenger, l1Messenger, home, remote, usdc, actors);
        vm.startPrank(admin);
        cMessenger.grantRole(Roles.RELAYER_ROLE, address(handler));
        l1Messenger.grantRole(Roles.RELAYER_ROLE, address(handler));
        vm.stopPrank();
        for (uint256 i = 0; i < actors.length; ++i) {
            _fund(actors[i], START_BALANCE);
            vm.prank(actors[i]);
            usdc.approve(address(home), type(uint256).max);
        }
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.runs = 48
    /// forge-config: default.invariant.depth = 40
    function invariant_remoteSupplyNeverExceedsLocked() public view {
        uint256 locked = home.locked();
        assertLe(remote.totalSupply(), locked, "remote supply <= locked at home");
        assertEq(
            locked, remote.totalSupply() + handler.inFlightToRemote() + handler.inFlightToHome(), "locked = supply + in flight"
        );
        assertEq(usdc.balanceOf(address(home)), locked, "home balance == locked");
        uint256 onCChain;
        for (uint256 i = 0; i < actors.length; ++i) {
            onCChain += usdc.balanceOf(actors[i]);
        }
        assertEq(onCChain + locked, START_BALANCE * actors.length, "no token created or lost");
    }

    /// @notice A scripted run through every handler action, so the campaign cannot pass by doing nothing.
    function test_handler_reachesEveryAction() public {
        handler.sendToRemote(0, 1, 700e6);
        handler.sendToRemote(1, 1, 300e6);
        handler.relay(1); // out of order: the second message first
        handler.relay(0);
        handler.sendToHome(1, 2, 250e6);
        assertLe(remote.totalSupply(), home.locked(), "in flight back home");
        handler.relay(0);
        assertEq(handler.sends(), 2, "sends");
        assertEq(handler.backHome(), 1, "sends back home");
        assertEq(handler.relays(), 3, "relays");
        assertEq(handler.pendingCount(), 0, "nothing pending");
        assertEq(remote.totalSupply(), 750e6, "supply");
        assertEq(home.locked(), 750e6, "locked");
        assertEq(usdc.balanceOf(actors[2]), START_BALANCE + 250e6, "released to the third actor");
        invariant_remoteSupplyNeverExceedsLocked();
    }
}
