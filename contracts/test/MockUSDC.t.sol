// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./utils/Test.sol";
import {MockUSDC} from "../contracts/mocks/MockUSDC.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

contract MockUSDCTest is Test {
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    MockUSDC internal usdc;
    address internal deployer;
    address internal alice;
    uint256 internal aliceKey;
    address internal bob;

    function setUp() public {
        deployer = makeAddr("deployer");
        (alice, aliceKey) = makeAddrAndKey("alice");
        bob = makeAddr("bob");
        vm.warp(1_796_256_000);
        vm.prank(deployer);
        usdc = new MockUSDC();
    }

    // ── Metadata and roles ──────────────────────────────────────────────────────────────

    function test_metadata() public view {
        assertEq(usdc.name(), "Test USDC");
        assertEq(usdc.symbol(), "tUSDC");
        assertEq(uint256(usdc.decimals()), 6, "decimals");
        assertEq(usdc.totalSupply(), 0, "supply");
        assertEq(usdc.FAUCET_LIMIT(), 10_000e6, "faucet limit");
        assertEq(usdc.MINTER_ROLE(), Roles.MINTER_ROLE, "minter role id");
    }

    function test_deployerHoldsAdminAndMinter() public view {
        assertTrue(usdc.hasRole(usdc.DEFAULT_ADMIN_ROLE(), deployer), "admin");
        assertTrue(usdc.hasRole(Roles.MINTER_ROLE, deployer), "minter");
        assertFalse(usdc.hasRole(Roles.MINTER_ROLE, alice), "alice not minter");
    }

    // ── Faucet ──────────────────────────────────────────────────────────────────────────

    function test_faucet_mintsToCaller() public {
        vm.expectEmit(true, true, false, true, address(usdc));
        emit Transfer(address(0), alice, 250e6);
        vm.prank(alice);
        usdc.faucet(250e6);
        assertEq(usdc.balanceOf(alice), 250e6, "balance");
        assertEq(usdc.totalSupply(), 250e6, "supply");
    }

    function test_faucet_acceptsExactLimit() public {
        vm.prank(alice);
        usdc.faucet(10_000e6);
        assertEq(usdc.balanceOf(alice), 10_000e6);
    }

    function test_faucet_repeatedCallsAccumulate() public {
        vm.startPrank(alice);
        usdc.faucet(10_000e6);
        usdc.faucet(10_000e6);
        usdc.faucet(1);
        vm.stopPrank();
        assertEq(usdc.balanceOf(alice), 20_000e6 + 1);
    }

    function test_faucet_revertsAboveLimit() public {
        vm.expectRevert(abi.encodeWithSelector(MockUSDC.InvalidFaucetAmount.selector, 10_000e6 + 1, 10_000e6));
        vm.prank(alice);
        usdc.faucet(10_000e6 + 1);
    }

    function test_faucet_revertsOnZero() public {
        vm.expectRevert(abi.encodeWithSelector(MockUSDC.InvalidFaucetAmount.selector, 0, 10_000e6));
        vm.prank(alice);
        usdc.faucet(0);
    }

    function testFuzz_faucet(uint256 amount) public {
        bool valid = amount != 0 && amount <= 10_000e6;
        if (!valid) {
            vm.expectRevert(abi.encodeWithSelector(MockUSDC.InvalidFaucetAmount.selector, amount, 10_000e6));
        }
        vm.prank(alice);
        usdc.faucet(amount);
        assertEq(usdc.balanceOf(alice), valid ? amount : 0, "minted exactly the request, or nothing");
        assertEq(usdc.totalSupply(), valid ? amount : 0, "supply");
    }

    // ── Mint ────────────────────────────────────────────────────────────────────────────

    function test_mint_byMinter() public {
        vm.expectEmit(true, true, false, true, address(usdc));
        emit Transfer(address(0), bob, 1_000_000e6);
        vm.prank(deployer);
        usdc.mint(bob, 1_000_000e6);
        assertEq(usdc.balanceOf(bob), 1_000_000e6);
    }

    function test_mint_revertsForNonMinter() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, Roles.MINTER_ROLE)
        );
        vm.prank(alice);
        usdc.mint(alice, 1e6);
    }

    function test_mint_grantedMinterCanMint_revokedCannot() public {
        vm.prank(deployer);
        usdc.grantRole(Roles.MINTER_ROLE, alice);
        vm.prank(alice);
        usdc.mint(bob, 5e6);
        assertEq(usdc.balanceOf(bob), 5e6);

        vm.prank(deployer);
        usdc.revokeRole(Roles.MINTER_ROLE, alice);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, Roles.MINTER_ROLE)
        );
        vm.prank(alice);
        usdc.mint(bob, 5e6);
    }

    function test_mint_revertsToZeroAddress() public {
        vm.expectRevert(abi.encodeWithSelector(IERC20Errors.ERC20InvalidReceiver.selector, address(0)));
        vm.prank(deployer);
        usdc.mint(address(0), 1e6);
    }

    // ── ERC-20 + permit ─────────────────────────────────────────────────────────────────

    function test_transferAndTransferFrom() public {
        vm.prank(alice);
        usdc.faucet(100e6);
        vm.prank(alice);
        assertTrue(usdc.transfer(bob, 40e6), "transfer");
        vm.prank(bob);
        usdc.approve(alice, 10e6);
        vm.prank(alice);
        assertTrue(usdc.transferFrom(bob, alice, 10e6), "transferFrom");
        assertEq(usdc.balanceOf(alice), 70e6, "alice");
        assertEq(usdc.balanceOf(bob), 30e6, "bob");
        assertEq(usdc.allowance(bob, alice), 0, "allowance spent");
    }

    function test_domainSeparator() public view {
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Test USDC"),
                keccak256("1"),
                block.chainid,
                address(usdc)
            )
        );
        assertEq(usdc.DOMAIN_SEPARATOR(), expected);
    }

    function test_permit_setsAllowanceAndNonce() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = _permitDigest(alice, bob, 123e6, 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(aliceKey, digest);

        vm.expectEmit(true, true, false, true, address(usdc));
        emit Approval(alice, bob, 123e6);
        usdc.permit(alice, bob, 123e6, deadline, v, r, s);
        assertEq(usdc.allowance(alice, bob), 123e6, "allowance");
        assertEq(usdc.nonces(alice), 1, "nonce");

        // replaying the same signature fails: the nonce moved on
        vm.expectRevert();
        usdc.permit(alice, bob, 123e6, deadline, v, r, s);
    }

    function test_permit_revertsWhenExpired() public {
        uint256 deadline = block.timestamp - 1;
        bytes32 digest = _permitDigest(alice, bob, 1e6, 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(aliceKey, digest);
        vm.expectRevert(abi.encodeWithSelector(ERC20Permit.ERC2612ExpiredSignature.selector, deadline));
        usdc.permit(alice, bob, 1e6, deadline, v, r, s);
    }

    function test_permit_revertsForWrongSigner() public {
        (address mallory, uint256 malloryKey) = makeAddrAndKey("mallory");
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = _permitDigest(alice, bob, 1e6, 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(malloryKey, digest);
        vm.expectRevert(abi.encodeWithSelector(ERC20Permit.ERC2612InvalidSigner.selector, mallory, alice));
        usdc.permit(alice, bob, 1e6, deadline, v, r, s);
    }

    function _permitDigest(address owner, address spender, uint256 value, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }
}
